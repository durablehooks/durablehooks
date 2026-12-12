/**
 * Acme's HTTP routes: the control endpoints a test or a person drives, and
 * the receivers Durablehooks delivers to.
 *
 * Every request to a receiver is printed, headers and body, so Acme run by
 * hand shows what arrives the way `scripts/receiver.ts` used to.
 */
import { Console, DateTime, Effect, Layer, Schema, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as ProviderConsent from "./ProviderConsent.ts";
import * as Emit from "./Emit.ts";
import * as Providers from "./Providers.ts";
import { Receivers } from "./Receivers.ts";
import { Behavior, Emit as EmitBody, ProviderEmit } from "./Wire.ts";

const decoder = new TextDecoder("utf-8", { fatal: true });

/** The body as text when it is printable, else its size. */
const printable = (body: Uint8Array): string => {
  if (body.byteLength === 0) {
    return "(empty body)";
  }
  if (body.byteLength > 4096) {
    return `(${body.byteLength} bytes)`;
  }
  try {
    return decoder.decode(body);
  } catch {
    return `(${body.byteLength} bytes, not text)`;
  }
};

const badRequest = (error: { readonly message: string }) =>
  HttpServerResponse.text(`${error.message}\n`, { status: 400 });

const json = (value: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(value, { status });

/** Records a request to a receiver and answers it as scripted. */
const receive = (receivers: Receivers["Service"]) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const params = yield* HttpRouter.params;
    const receiver = params["name"] ?? "";
    const url = new URL(request.url, "http://acme");
    const body = new Uint8Array(yield* request.arrayBuffer);
    const { received, plan } = yield* receivers.record(receiver, {
      method: request.method,
      path: params["*"] === undefined ? "/" : `/${params["*"]}`,
      query: url.search.replace(/^\?/, ""),
      headers: { ...request.headers },
      bodyBase64: Buffer.from(body).toString("base64"),
    });

    yield* Console.log(
      [
        "",
        `${received.method} ${url.pathname}${url.search}  -> ${receiver} #${received.number}, ${plan._tag === "Answer" ? plan.status : plan._tag.toLowerCase()}`,
        ...Object.entries(received.headers).map(
          ([name, value]) => `  ${name}: ${value}`,
        ),
        "",
        printable(body),
      ].join("\n"),
    );

    switch (plan._tag) {
      case "Hang":
        // Answered with nothing until `POST /reset`, then dropped.
        yield* plan.released;
        return HttpServerResponse.stream(Stream.fail("released by reset"));
      case "Drop":
        // A body that fails before its first byte makes Bun close the
        // connection without writing a response.
        return HttpServerResponse.stream(Stream.fail("dropped as asked"));
      case "Answer":
        if (plan.delayMs > 0) {
          yield* Effect.sleep(plan.delayMs);
        }
        return HttpServerResponse.text(plan.body, {
          status: plan.status,
          headers: plan.headers,
        });
    }
  });

const emitWith = Effect.fnUntraced(function* (
  to: string,
  method: string,
  webhook: Providers.Webhook,
  count: number | undefined,
  concurrency: number | undefined,
) {
  const emitted = yield* Emit.send({
    to,
    method,
    webhook,
    count: count ?? 1,
    concurrency: concurrency ?? 1,
  });
  return json(emitted);
});

const emit = Effect.gen(function* () {
  const body = yield* HttpServerRequest.schemaBodyJson(EmitBody);
  const webhook = yield* Emit.webhookOf(body);
  return yield* emitWith(
    body.to,
    body.method ?? "POST",
    webhook,
    body.count,
    body.concurrency,
  );
});

const emitProvider = (
  make: (event: string, now: DateTime.Utc) => Providers.Webhook,
  defaultEvent: string,
) =>
  Effect.gen(function* () {
    const body = yield* HttpServerRequest.schemaBodyJson(ProviderEmit);
    const webhook = make(body.event ?? defaultEvent, yield* DateTime.now);
    return yield* emitWith(
      body.to,
      "POST",
      webhook,
      body.count,
      body.concurrency,
    );
  });

const Query = Schema.Struct({
  wait: Schema.optionalKey(Schema.NumberFromString),
  timeout: Schema.optionalKey(Schema.NumberFromString),
});

const received = (receivers: Receivers["Service"]) =>
  Effect.gen(function* () {
    const params = yield* HttpRouter.params;
    const query = yield* HttpServerRequest.schemaSearchParams(Query);
    const page = yield* receivers.received(
      params["name"] ?? "",
      query.wait ?? 0,
      // Long enough to wait for a delivery, short enough to stay under a
      // client's own timeout.
      Math.min(query.timeout ?? 30_000, 120_000),
    );
    return json(page);
  });

const script = (receivers: Receivers["Service"]) =>
  Effect.gen(function* () {
    const params = yield* HttpRouter.params;
    const behavior = yield* HttpServerRequest.schemaBodyJson(Behavior);
    yield* receivers.script(params["name"] ?? "", behavior);
    return json({ receiver: params["name"], behavior });
  });

/** Turns a request Acme cannot use into a 400 that says why. */
const refusing = <E extends { readonly message: string }, R>(
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) => Effect.catch(handler, (error) => Effect.succeed(badRequest(error)));

export const routes = HttpRouter.addAll(
  Effect.gen(function* () {
    const receivers = yield* Receivers;
    return [
      ...ProviderConsent.routes(),
      HttpRouter.route("GET", "/health", Effect.succeed(json({ ok: true }))),
      HttpRouter.route(
        "POST",
        "/reset",
        Effect.as(receivers.reset, json({ ok: true })),
      ),
      HttpRouter.route("POST", "/emit", refusing(emit)),
      HttpRouter.route(
        "POST",
        "/emit/stripe",
        refusing(emitProvider(Providers.stripe, "payment_intent.succeeded")),
      ),
      HttpRouter.route(
        "POST",
        "/emit/github",
        refusing(emitProvider(Providers.github, "push")),
      ),
      HttpRouter.route(
        "PUT",
        "/receivers/:name/behavior",
        refusing(script(receivers)),
      ),
      HttpRouter.route(
        "GET",
        "/receivers/:name/received",
        refusing(received(receivers)),
      ),
      HttpRouter.route(
        "GET",
        "/receivers",
        Effect.map(receivers.everything, (all) => json(all)),
      ),
      HttpRouter.route("*", "/hooks/:name", receive(receivers)),
      HttpRouter.route("*", "/hooks/:name/*", receive(receivers)),
    ];
  }),
).pipe(Layer.provide(Receivers.layer));
