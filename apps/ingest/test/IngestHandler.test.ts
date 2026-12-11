/**
 * What a sender is answered: 200 once the webhook is kept, a refusal for
 * one that never will be as it is, and 503 with `Retry-After` for one that
 * was not stored this time, whether a store failed, something broke or a
 * secret could not be read. A suspended environment is a 403, and a
 * deleted one an address nobody has. A held webhook is a 401 naming the
 * request and not the reason; one verified, or failed in report mode, a
 * 200. A webhook the terms refuse is a 429 with `Retry-After` until the
 * refusal ends, at most a day; one that would be held while held ones are
 * not kept, a 401 that names no request.
 */
import { describe, expect } from "bun:test";
import { AllowanceReached } from "@durablehooks/delivery/application/AllowanceReached";
import { EnvironmentPaused } from "@durablehooks/delivery/application/EnvironmentPaused";
import { HeldNotKept } from "@durablehooks/delivery/application/HeldNotKept";
import {
  type IncomingRequest,
  PayloadTooLarge,
  Received,
} from "@durablehooks/delivery/application/Requests";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import {
  maxBodyBytes,
  ReceivedRequestSummary,
} from "@durablehooks/delivery/domain/ReceivedRequest";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import { EnvironmentGone } from "@durablehooks/environment/EnvironmentRpc";
import {
  EnvironmentUnreachable,
  type ReceiveError,
} from "@durablehooks/environment/EnvironmentClient";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Option } from "effect";
import { TestClock } from "effect/testing";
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
) => Effect.Effect<Received, ReceiveError>;

/** `received`, with this verdict, and the deliveries a verdict leaves it. */
const judged = (verification: Verification) =>
  new Received({
    request: new ReceivedRequestSummary({
      ...received.request,
      verification,
    }),
    deliveries: verification.held ? [] : [deliveryId],
  });

const failedFor = (mode: "enforce" | "report") =>
  new Verification({
    status: "failed",
    mode,
    reason: "NoMatch",
    scheme: "stripe",
    check: { steps: [], verdict: { _tag: "Failed" } },
  });

/**
 * Posts to ingest with `receive` standing in for the object, and answers
 * what it was told.
 */
const post = (
  receive: Receive,
  init: { readonly path?: string; readonly method?: string } = {},
) =>
  Effect.gen(function* () {
    const response = yield* IngestHandler.make({
      environmentAt: (address) =>
        Effect.succeed(
          address === "local" ? Option.some(environmentId) : Option.none(),
        ),
      receive,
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
      });
    }),
  );

  it.effect(
    "a held webhook is a 401 naming the request, never why it failed",
    () =>
      Effect.gen(function* () {
        const answer = yield* post(() =>
          Effect.succeed(judged(failedFor("enforce"))),
        );
        expect(answer).toEqual({
          status: 401,
          retryAfter: null,
          body: { id: requestId, error: IngestHandler.heldMessage },
        });
        expect(JSON.stringify(answer.body)).not.toContain("NoMatch");
        expect(JSON.stringify(answer.body)).not.toContain("stripe");
      }),
  );

  it.effect(
    "a verified webhook, and one failed in report mode, are kept and sent on: 200",
    () =>
      Effect.gen(function* () {
        const verified = new Verification({
          status: "verified",
          mode: "enforce",
          reason: null,
          scheme: "stripe",
          check: { steps: [], verdict: { _tag: "Verified" } },
        });
        for (const verification of [verified, failedFor("report")]) {
          const answer = yield* post(() =>
            Effect.succeed(judged(verification)),
          );
          expect(answer).toEqual({
            status: 200,
            retryAfter: null,
            body: { id: requestId, deliveries: [deliveryId] },
          });
        }
      }),
  );

  it.effect(
    "a secret that could not be read is no verdict: a 503, to send again",
    () =>
      Effect.gen(function* () {
        // As the contract declares them, by tag: ingest knows no more of
        // the signatures context than that.
        const secretErrors = [
          { _tag: "SecretsKeyUnavailable", message: "The key is unreadable." },
          { _tag: "SecretUnreadable", kind: "source", name: "stripe" },
        ] as unknown as ReadonlyArray<
          Extract<
            ReceiveError,
            { readonly _tag: "SecretsKeyUnavailable" | "SecretUnreadable" }
          >
        >;
        for (const error of secretErrors) {
          const answer = yield* post(() => Effect.fail(error));
          expect(answer).toEqual({
            status: 503,
            retryAfter: IngestHandler.retryAfterSeconds,
            body: { error: "Request not stored. Send it again." },
          });
        }
      }),
  );

  it.effect("refuses what will never be kept as it is", () =>
    Effect.gen(function* () {
      const never = () => Effect.die("not reached");
      expect((yield* post(never, { path: "/elsewhere" })).status).toBe(404);
      expect((yield* post(never, { path: "/in/nobody/x" })).status).toBe(404);
      expect((yield* post(never, { method: "CONNECT" })).status).toBe(405);
      expect(
        yield* post(() =>
          Effect.fail(new PayloadTooLarge({ size: 2, limit: 1 })),
        ),
      ).toMatchObject({ status: 413, body: { error: "Body exceeds 1 bytes" } });
    }),
  );

  it.effect(
    "refuses a body that says it is over the limit before reading it or asking anyone",
    () =>
      Effect.gen(function* () {
        const asked: Array<string> = [];
        const response = yield* IngestHandler.make({
          environmentAt: (address) =>
            Effect.sync(() => {
              asked.push(address);
              return Option.some(environmentId);
            }),
          receive: () => Effect.die("not reached"),
        }).pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(
              new Request("http://ingest.test/in/local/stripe", {
                method: "POST",
                headers: { "content-length": String(maxBodyBytes + 1) },
                body: "{}",
              }),
            ),
          ),
        );
        const web = HttpServerResponse.toWeb(response);

        expect(web.status).toBe(413);
        expect(yield* Effect.promise(() => web.text())).toBe(
          `{"error":"Body exceeds ${maxBodyBytes} bytes"}`,
        );
        expect(asked).toEqual([]);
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
          body: { error: "Request not stored. Send it again." },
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
    "a suspended environment is a 403: it takes webhooks once resumed",
    () =>
      Effect.gen(function* () {
        const answer = yield* post(() =>
          Effect.fail(new EnvironmentPaused({})),
        );
        expect(answer).toEqual({
          status: 403,
          retryAfter: null,
          body: { error: "This environment is suspended" },
        });
      }),
  );

  it.effect("a deleted environment is an address nobody has", () =>
    Effect.gen(function* () {
      const answer = yield* post(() => Effect.fail(new EnvironmentGone({})));
      expect(answer).toEqual({
        status: 404,
        retryAfter: null,
        body: { error: "No environment has this address" },
      });
    }),
  );

  it.effect(
    "a webhook the terms refuse is a 429 that says until when, in whole seconds",
    () =>
      Effect.gen(function* () {
        const now = Date.UTC(2026, 11, 31, 23, 0, 0);
        const endOfMonth = Date.UTC(2027, 0, 1, 0, 0, 0);
        yield* TestClock.setTime(now);
        const answer = yield* post(() =>
          Effect.fail(new AllowanceReached({ until: endOfMonth })),
        );
        expect(answer).toEqual({
          status: 429,
          retryAfter: "3600",
          body: {
            error:
              "Allowance reached: webhooks are refused until 2027-01-01T00:00:00.000Z. Send it again then, or upgrade the plan.",
          },
        });
      }),
  );

  it.effect(
    "a refusal's Retry-After is at least a second and at most a day",
    () =>
      Effect.gen(function* () {
        const now = Date.UTC(2026, 11, 1, 0, 0, 0);
        yield* TestClock.setTime(now);
        const waited = (until: number) =>
          Effect.map(
            post(() => Effect.fail(new AllowanceReached({ until }))),
            (answer) => answer.retryAfter,
          );
        expect(yield* waited(now + 30 * 24 * 60 * 60 * 1000)).toBe("86400");
        expect(yield* waited(now + 1_500)).toBe("2");
        expect(yield* waited(now + 1)).toBe("1");
        // Ended by the time it was answered: try again at once.
        expect(yield* waited(now - 5_000)).toBe("1");
      }),
  );

  it.effect(
    "a webhook held while held ones are not kept is a 401 naming no request",
    () =>
      Effect.gen(function* () {
        const answer = yield* post(() => Effect.fail(new HeldNotKept({})));
        expect(answer).toEqual({
          status: 401,
          retryAfter: null,
          body: { error: IngestHandler.heldNotKeptMessage },
        });
      }),
  );
});
