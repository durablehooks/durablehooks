/** Only fixed trigger modes accept the runner token. The independent sink
 * verifies the raw delivery before correlating its signed event and IDs. */
import {
  ByteSize,
  DateTime,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";
import { Mac, SecureRandom } from "effect/crypto";
import {
  FetchHttpClient,
  HttpRouter,
  HttpServerRequest as Request,
  HttpServerResponse as Response,
} from "effect/http";
import * as Probe from "./Probe.ts";
import { standard, type Settings } from "./Settings.ts";
import { digest, type Store } from "./Store.ts";

const headers = { "cache-control": "no-store" };
const empty = (status: number) => Response.empty({ status, headers });
const fixture = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.String.check(Schema.isPattern(/^evt_[0-9a-f-]{36}$/)),
      object: Schema.Literal("event"),
      type: Schema.Literal("invoice.paid"),
      livemode: Schema.Literal(false),
    }),
  ),
);
const sink = Effect.fn("Probe.sink")(function* (
  settings: Settings,
  store: Store,
) {
  const request = yield* Request.HttpServerRequest;
  const h = request.headers;
  const body = new Uint8Array(yield* request.arrayBuffer);
  const check = yield* standard.verify(
    { headers: h, body },
    [settings.sink],
    yield* DateTime.now,
  );
  if (!check.verified) return empty(401);
  const delivery = h["webhook-id"],
    id = h["x-durablehooks-request-id"];
  const payload = fixture(new TextDecoder().decode(body));
  if (
    !Schema.is(Probe.deliveryId)(delivery) ||
    !Schema.is(Probe.requestId)(id) ||
    delivery !== h["x-durablehooks-delivery-id"] ||
    h["x-durablehooks-verified"] !== "true" ||
    h["x-durablehooks-test"] === "true" ||
    Option.isNone(payload)
  )
    return empty(403);
  return empty(
    (yield* store.received(payload.value.id, id, delivery)) ? 204 : 403,
  );
});

const failed = (stage: string, status = 503) =>
  Response.jsonUnsafe({ ok: false, stage }, { status, headers });
const trigger = Effect.fn("Probe.trigger")(function* (
  settings: Settings,
  store: Store,
  mode: "smoke" | "hourly",
) {
  const request = yield* Request.HttpServerRequest;
  const auth = request.headers.authorization;
  const nonce = crypto.randomUUID();
  if (
    !auth ||
    (yield* digest(nonce + auth)) !==
      (yield* digest(nonce + "Bearer " + Redacted.value(settings.runner)))
  )
    return failed("runner", 401);
  return yield* Probe.run(settings, store, mode).pipe(
    Effect.timeoutOrElse({
      duration: "45 seconds",
      orElse: () => Effect.fail("timeout" as const),
    }),
    Effect.match({
      onFailure: (stage) => failed(stage),
      onSuccess: () => Response.jsonUnsafe({ ok: true, mode }, { headers }),
    }),
    Effect.catchCause(() => Effect.succeed(failed("internal"))),
    Effect.withTracerEnabled(false),
  );
});

export const routes = (settings: Settings, store: Store) =>
  Layer.mergeAll(
    HttpRouter.add(
      "POST",
      "/sink",
      sink(settings, store).pipe(
        Effect.provideService(Request.MaxBodySize, ByteSize.kibibytes(8)),
        Effect.catchCause(() => Effect.succeed(empty(503))),
      ),
    ),
    HttpRouter.add("POST", "/smoke", trigger(settings, store, "smoke")),
    HttpRouter.add("POST", "/hourly", trigger(settings, store, "hourly")),
  ).pipe(
    HttpRouter.provideRequest(
      Layer.mergeAll(
        FetchHttpClient.layer,
        Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Mac.layerWebCrypto.pipe(
          Layer.provideMerge(SecureRandom.layerWebCrypto),
        ),
      ),
    ),
  );
