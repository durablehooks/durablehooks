/**
 * `dh` sends a request again after a 503, when that is safe, and only a few
 * times.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Clock, Duration, Effect, Fiber } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import * as Unavailable from "../src/Unavailable.ts";

const url = "https://api.example.com/v1/whoami";

/**
 * A server that answers with these statuses in turn (the last one from
 * then on), and records when, on the test's clock, each request came.
 */
const server = (
  statuses: ReadonlyArray<number>,
  headers: Record<string, string> = {},
) => {
  const asked: Array<number> = [];
  const client = HttpClient.make((request) =>
    Effect.gen(function* () {
      asked.push(yield* Clock.currentTimeMillis);
      const status =
        statuses[Math.min(asked.length, statuses.length) - 1] ?? 200;
      return HttpClientResponse.fromWeb(
        request,
        new Response(null, { status, headers }),
      );
    }),
  );
  return { asked, client: Unavailable.client(client) };
};

/** Lets the request's fiber run what the clock has woken. */
const settle = Effect.promise(
  () => new Promise<void>((resolve) => setTimeout(resolve, 1)),
);

const send = (
  client: HttpClient.HttpClient,
  request: HttpClientRequest.HttpClientRequest,
  seconds: number,
) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(client.execute(request));
    for (let tick = 0; tick < seconds * 4; tick++) {
      yield* settle;
      yield* TestClock.adjust("250 millis");
    }
    yield* settle;
    return (yield* Fiber.join(fiber)).status;
  });

describe("Unavailable.client", () => {
  it.effect("asks again after a 503, and gives the answer that came", () =>
    Effect.gen(function* () {
      const { asked, client } = server([503, 503, 200]);

      const status = yield* send(client, HttpClientRequest.get(url), 5);

      expect(status).toBe(200);
      expect(asked).toEqual([0, 1_000, 2_000]);
    }),
  );

  it.effect("waits as long as Retry-After says, within bounds", () =>
    Effect.gen(function* () {
      const { asked, client } = server([503, 200], { "retry-after": "60" });

      yield* send(client, HttpClientRequest.get(url), 5);

      expect(asked).toEqual([0, 2_000]);
    }),
  );

  it.effect("gives up after three more tries, with the last answer", () =>
    Effect.gen(function* () {
      const { asked, client } = server([503]);

      const status = yield* send(client, HttpClientRequest.get(url), 10);

      expect(status).toBe(503);
      expect(asked).toHaveLength(1 + Unavailable.retries);
    }),
  );

  it.effect("never sends a POST twice", () =>
    Effect.gen(function* () {
      const { asked, client } = server([503, 200]);

      const status = yield* send(client, HttpClientRequest.post(url), 5);

      expect(status).toBe(503);
      expect(asked).toEqual([0]);
    }),
  );

  it.effect("leaves other failures alone", () =>
    Effect.gen(function* () {
      for (const failure of [500, 502, 401, 404]) {
        const { asked, client } = server([failure, 200]);

        const status = yield* send(client, HttpClientRequest.get(url), 3);

        expect(status).toBe(failure);
        expect(asked).toHaveLength(1);
      }
    }),
  );

  it.effect("sends a PUT or DELETE again: doing either twice is harmless", () =>
    Effect.sync(() => {
      expect(Unavailable.isRepeatable(HttpClientRequest.put(url))).toBe(true);
      expect(Unavailable.isRepeatable(HttpClientRequest.delete(url))).toBe(
        true,
      );
      expect(Unavailable.isRepeatable(HttpClientRequest.patch(url))).toBe(
        false,
      );
    }),
  );
});

describe("Unavailable.waitFor", () => {
  it.effect("reads Retry-After in seconds, or waits a second", () =>
    Effect.sync(() => {
      const answer = (headers: Record<string, string>) =>
        Duration.toMillis(
          Unavailable.waitFor(
            HttpClientResponse.fromWeb(
              HttpClientRequest.get(url),
              new Response(null, { status: 503, headers }),
            ),
          ),
        );

      expect(answer({})).toBe(1_000);
      expect(answer({ "retry-after": "1" })).toBe(1_000);
      expect(answer({ "retry-after": "0" })).toBe(250);
      expect(answer({ "retry-after": "soon" })).toBe(1_000);
    }),
  );
});
