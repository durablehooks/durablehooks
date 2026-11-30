/**
 * Acme's own routes beside the contract: the receivers the service
 * delivers to, `/hooks/<receiver>`, and `POST /tick`, which runs one tick
 * now and says what it did (503 if it could not send, or its ledger could
 * not answer) (a local `alchemy dev` may not fire crons, and
 * after a deploy it is the quickest way to see Acme work).
 *
 * A receiver answers after the delay its plan says, so a slow answer is
 * really slow: the time is spent waiting, not working.
 */
import { DateTime, Duration, Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Receiver from "../application/Receiver.ts";
import { Settings } from "../application/Settings.ts";
import * as Tick from "../application/Tick.ts";
import * as BearerToken from "./BearerToken.ts";

const receive = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const params = yield* HttpRouter.params;
  // A stranger is turned away on the headers alone: no body is read for
  // a request that does not carry an event's token.
  if (Option.isNone(yield* Receiver.claims(request.headers))) {
    return HttpServerResponse.text("No such event.\n", {
      status: Receiver.notOurs.status,
    });
  }
  const body = new Uint8Array(yield* request.arrayBuffer);
  const answer = yield* Receiver.receive({
    receiver: params["receiver"] ?? "",
    headers: request.headers,
    body,
  });
  if (answer.delaySeconds > 0) {
    yield* Effect.sleep(Duration.seconds(answer.delaySeconds));
  }
  return HttpServerResponse.text(
    answer.status === Receiver.notOurs.status ? "No such event.\n" : "ok\n",
    { status: answer.status },
  );
}).pipe(
  // The ledger could not keep the arrival: ask for the attempt again.
  Effect.catchTag("LedgerError", (error) =>
    Effect.logError("could not record an arrival", error).pipe(
      Effect.as(HttpServerResponse.text("Try again.\n", { status: 503 })),
    ),
  ),
);

const tick = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const settings = yield* Settings;
  const allowed = yield* BearerToken.matches(
    request.headers["authorization"],
    settings.reportToken,
  );
  if (!allowed) {
    return HttpServerResponse.jsonUnsafe(
      {
        _tag: "CanaryUnauthorized",
        message: "Send the canary's report token as a bearer token.",
      },
      { status: 401 },
    );
  }
  const result = yield* DateTime.now.pipe(Effect.flatMap(Tick.run));
  // Checked and pruned, but could not send: a failure, said with what the
  // tick did.
  return result.sendFailed === null
    ? HttpServerResponse.jsonUnsafe(result)
    : HttpServerResponse.jsonUnsafe(
        {
          _tag: "CanaryUnavailable",
          message: `Acme could not send: ${result.sendFailed}`,
          tick: result,
        },
        { status: 503 },
      );
}).pipe(
  Effect.catchTag("LedgerError", (error) =>
    Effect.succeed(
      HttpServerResponse.jsonUnsafe(
        { _tag: "CanaryUnavailable", message: error.message },
        { status: 503 },
      ),
    ),
  ),
);

export const layer = Layer.mergeAll(
  HttpRouter.add("POST", "/hooks/:receiver", receive),
  HttpRouter.add("POST", "/tick", tick),
);
