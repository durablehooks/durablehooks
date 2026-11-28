/**
 * What a sender is answered: 200 once the webhook is kept, a refusal for
 * one that never will be as it is, and 503 with `Retry-After` for one that
 * was not stored this time, whether a store failed or something broke. A
 * suspended environment is a 403, and a deleted one an address nobody has,
 * which is forgotten.
 */
import { describe, expect } from "bun:test";
import { EnvironmentPaused } from "@durablehooks/delivery/application/EnvironmentPaused";
import {
  type IncomingRequest,
  PayloadTooLarge,
  Received,
} from "@durablehooks/delivery/application/Requests";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { ReceivedRequestSummary } from "@durablehooks/delivery/domain/ReceivedRequest";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentGone } from "@durablehooks/environment/Environment";
import { EnvironmentUnreachable } from "@durablehooks/environment/EnvironmentClient";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Option, Ref } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import * as IngestHandler from "../src/IngestHandler.ts";

const environmentId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const requestId = RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const deliveryId = DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC");

const received = new Received({
  request: new ReceivedRequestSummary({
    id: requestId,
    environmentId,
    receivedAt: DateTime.makeUnsafe("2026-11-28T12:00:00Z"),
    method: "POST",
    path: "/stripe",
    query: "",
    source: "stripe",
    contentType: null,
    bodySize: 2,
  }),
  deliveries: [deliveryId],
});

type Receive = (
  input: IncomingRequest,
) => Effect.Effect<
  Received,
  | PayloadTooLarge
  | EnvironmentPaused
  | EnvironmentGone
  | PersistenceError
  | EnvironmentUnreachable
>;

/**
 * Posts to ingest with `receive` standing in for the object, and answers
 * what it was told, with the addresses it forgot.
 */
const post = (
  receive: Receive,
  init: { readonly path?: string; readonly method?: string } = {},
) =>
  Effect.gen(function* () {
    const forgotten = yield* Ref.make<ReadonlyArray<string>>([]);
    const response = yield* IngestHandler.make({
      environmentAt: (address) =>
        Effect.succeed(
          address === "local" ? Option.some(environmentId) : Option.none(),
        ),
      receive,
      forget: (address) =>
        Ref.update(forgotten, (addresses) => [...addresses, address]),
    }).pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(
          new Request(`http://ingest.test${init.path ?? "/in/local/stripe"}`, {
            method: init.method ?? "POST",
            body: init.method === "GET" ? null : "{}",
          }),
        ),
      ),
    );
    const web = HttpServerResponse.toWeb(response);
    return {
      status: web.status,
      retryAfter: web.headers.get("retry-after"),
      body: (yield* Effect.promise(() => web.json())) as unknown,
      forgotten: yield* Ref.get(forgotten),
    };
  });

describe("IngestHandler", () => {
  it.effect("a webhook kept is a 200 naming its request and deliveries", () =>
    Effect.gen(function* () {
      const answer = yield* post(() => Effect.succeed(received));
      expect(answer).toEqual({
        status: 200,
        retryAfter: null,
        body: { id: requestId, deliveries: [deliveryId] },
        forgotten: [],
      });
    }),
  );

  it.effect("refuses what will never be kept as it is", () =>
    Effect.gen(function* () {
      const never = () => Effect.die("not reached");
      expect((yield* post(never, { path: "/elsewhere" })).status).toBe(404);
      expect((yield* post(never, { path: "/in/nobody/x" })).status).toBe(404);
      expect((yield* post(never, { method: "CONNECT" })).status).toBe(405);
      expect(
        (yield* post(() =>
          Effect.fail(new PayloadTooLarge({ size: 2, limit: 1 })),
        )).status,
      ).toBe(413);
    }),
  );

  it.effect("a store that failed is a 503 that says when to try again", () =>
    Effect.gen(function* () {
      for (const error of [
        new EnvironmentUnreachable({
          environmentId,
          cause: new Error("Network connection lost."),
        }),
        new PersistenceError({
          operation: "RequestRepository.add",
          cause: new Error("SQLITE_FULL"),
        }),
      ]) {
        const answer = yield* post(() => Effect.fail(error));
        expect(answer).toEqual({
          status: 503,
          retryAfter: IngestHandler.retryAfterSeconds,
          body: { error: "Could not store the request" },
          forgotten: [],
        });
      }
    }),
  );

  it.effect("so is a defect: the sender must still send it again", () =>
    Effect.gen(function* () {
      const answer = yield* post(() => Effect.die(new Error("a bug")));
      expect(answer.status).toBe(503);
      expect(answer.retryAfter).toBe("1");
    }),
  );

  it.effect(
    "a suspended environment is a 403, and nothing is forgotten: it takes webhooks once resumed",
    () =>
      Effect.gen(function* () {
        const answer = yield* post(() =>
          Effect.fail(new EnvironmentPaused({})),
        );
        expect(answer).toEqual({
          status: 403,
          retryAfter: null,
          body: { error: "This environment is suspended" },
          forgotten: [],
        });
      }),
  );

  it.effect(
    "a deleted environment is an address nobody has, and the address is forgotten",
    () =>
      Effect.gen(function* () {
        const answer = yield* post(() => Effect.fail(new EnvironmentGone({})));
        expect(answer).toEqual({
          status: 404,
          retryAfter: null,
          body: { error: "No environment has this address" },
          forgotten: ["local"],
        });
      }),
  );
});
