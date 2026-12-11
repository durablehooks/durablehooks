import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Clock, Effect, Fiber, Layer, Redacted, Result } from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import * as DeviceSignIn from "../src/DeviceSignIn.ts";

const apiUrl = "https://api.example.com";

const code: DeviceSignIn.DeviceCode = {
  device_code: "device-code",
  user_code: "ABCDEFGH",
  verification_uri: `${apiUrl}/device`,
  verification_uri_complete: `${apiUrl}/device?user_code=ABCDEFGH`,
  expires_in: 600,
  interval: 2,
};

type Answer =
  { readonly status: number; readonly body: unknown } | "unreachable";

const expired = "The code expired. Run dh login again.";

const pending = { status: 400, body: { error: "authorization_pending" } };
const slowDown = { status: 400, body: { error: "slow_down" } };
const granted = {
  status: 200,
  body: { access_token: "session-token", token_type: "Bearer" },
};

/**
 * A token endpoint that gives these answers in turn, and records when, on
 * the test's clock, each request came.
 */
const tokenEndpoint = (answers: ReadonlyArray<Answer>) => {
  const asked: Array<number> = [];
  const client = HttpClient.make((request) =>
    Effect.gen(function* () {
      asked.push(yield* Clock.currentTimeMillis);
      const answer = answers[asked.length - 1] ?? pending;
      if (answer === "unreachable") {
        return yield* new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request }),
        });
      }
      return HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify(answer.body), {
          status: answer.status,
          headers: { "content-type": "application/json" },
        }),
      );
    }),
  );
  return { asked, layer: Layer.succeed(HttpClient.HttpClient, client) };
};

/** Lets the polling fiber run what the clock has woken. */
const settle = Effect.promise(
  () => new Promise<void>((resolve) => setTimeout(resolve, 1)),
);

/** Polls for a code, moving the test clock a second at a time. */
const poll = (answers: ReadonlyArray<Answer>, seconds: number) =>
  Effect.gen(function* () {
    const endpoint = tokenEndpoint(answers);
    const fiber = yield* DeviceSignIn.awaitApproval(apiUrl, code).pipe(
      Effect.provide(endpoint.layer),
      Effect.forkChild,
    );
    for (let second = 0; second < seconds; second++) {
      yield* settle;
      yield* TestClock.adjust("1 second");
    }
    yield* settle;
    const result = yield* Effect.result(Fiber.join(fiber));
    return { result, asked: endpoint.asked };
  });

/** The token polling gave, or the message it failed with. */
const outcome = (
  result: Result.Result<Redacted.Redacted, { message: string }>,
) =>
  Result.match(result, {
    onSuccess: (token) => ({ token: Redacted.value(token) }),
    onFailure: (error) => ({ message: error.message }),
  });

describe("DeviceSignIn.awaitApproval", () => {
  it.effect(
    "asks at the interval, waits longer when told to, and gives the token",
    () =>
      Effect.gen(function* () {
        const { result, asked } = yield* poll([pending, slowDown, granted], 12);

        expect(outcome(result)).toEqual({ token: "session-token" });
        // 2 seconds apart, then 5 seconds longer after `slow_down`.
        expect(asked).toEqual([2_000, 4_000, 11_000]);
      }),
  );

  it.effect(
    "asks again after the API could not answer, and still gives the token",
    () =>
      Effect.gen(function* () {
        const unavailable = {
          status: 503,
          body: { code: "SERVICE_UNAVAILABLE", message: "Try again." },
        };
        const failed = { status: 500, body: null };
        const { result, asked } = yield* poll(
          [pending, unavailable, failed, granted],
          9,
        );

        expect(outcome(result)).toEqual({ token: "session-token" });
        // Every answer is one poll, at the same interval: a 5xx is not the
        // end of the login, and is not sent again early.
        expect(asked).toEqual([2_000, 4_000, 6_000, 8_000]);
      }),
  );

  it.effect(
    "asks a tenth of a second apart when the API says no interval, as a local stack does",
    () =>
      Effect.gen(function* () {
        const endpoint = tokenEndpoint([pending, pending, granted]);
        const fiber = yield* DeviceSignIn.awaitApproval(apiUrl, {
          ...code,
          interval: 0,
        }).pipe(Effect.provide(endpoint.layer), Effect.forkChild);
        for (let step = 0; step < 4; step++) {
          yield* settle;
          yield* TestClock.adjust("100 millis");
        }
        yield* settle;
        const result = yield* Effect.result(Fiber.join(fiber));

        expect(outcome(result)).toEqual({ token: "session-token" });
        expect(endpoint.asked).toEqual([100, 200, 300]);
      }),
  );

  it.effect("says so when the sign-in was denied", () =>
    Effect.gen(function* () {
      const { result, asked } = yield* poll(
        [pending, { status: 400, body: { error: "access_denied" } }],
        5,
      );

      expect(outcome(result)).toEqual({
        message: "Login denied in the browser. Nothing stored.",
      });
      expect(asked).toHaveLength(2);
    }),
  );

  it.effect("says so when the API reports the code expired", () =>
    Effect.gen(function* () {
      const { result } = yield* poll(
        [{ status: 400, body: { error: "expired_token" } }],
        3,
      );

      expect(outcome(result)).toEqual({ message: expired });
    }),
  );

  it.effect("stops asking once the code's lifetime is over", () =>
    Effect.gen(function* () {
      const endpoint = tokenEndpoint([]);
      const fiber = yield* DeviceSignIn.awaitApproval(apiUrl, {
        ...code,
        expires_in: 6,
      }).pipe(Effect.provide(endpoint.layer), Effect.forkChild);
      for (let second = 0; second < 8; second++) {
        yield* settle;
        yield* TestClock.adjust("1 second");
      }
      yield* settle;
      const result = yield* Effect.result(Fiber.join(fiber));

      expect(outcome(result)).toEqual({ message: expired });
      expect(endpoint.asked).toEqual([2_000, 4_000]);
    }),
  );

  it.effect("says when nothing answers", () =>
    Effect.gen(function* () {
      const { result } = yield* poll(["unreachable"], 3);

      expect(outcome(result)).toEqual({
        message: `Nothing answered at ${apiUrl}.`,
      });
    }),
  );
});

describe("DeviceSignIn.formatCode", () => {
  it.effect("splits a code in two, as the page shows it", () =>
    Effect.sync(() => {
      expect(DeviceSignIn.formatCode("ABCDEFGH")).toBe("ABCD-EFGH");
    }),
  );
});
