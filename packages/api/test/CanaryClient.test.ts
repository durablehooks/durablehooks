/**
 * Reading the canary: its settings, what is sent to it, and every way of
 * failing to read it as the control plane's contract says it. Against a
 * fake `HttpClient`, so nothing leaves the process.
 */
import { describe, expect } from "bun:test";
import { CanaryEventId } from "@durablehooks/api/Canary";
import { it } from "@durablehooks/testing/it";
import { Effect, Fiber, Layer, Option, Redacted, Result } from "effect";
import {
  HttpClient,
  HttpClientError,
  type HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { TestClock } from "effect/testing";
import * as Canary from "../src/CanaryClient.ts";

const token = "canary-token-for-tests-only";
const origin = "https://canary.example.test";
const settings = Option.some({ url: origin, token: Redacted.make(token) });

const at = "2026-11-30T12:00:00.000Z";

const reportBody = {
  generatedAt: at,
  target: { api: "https://api.example.test", environmentId: "env_1" },
  from: "2026-11-29T12:00:00.000Z",
  until: at,
  lastSentAt: at,
  lastCheckedAt: null,
  sent: 3,
  right: 2,
  open: 1,
  wrong: 0,
  firstAttemptMillis: { median: 120, p99: 900 },
  repeats: 0,
  scenarios: [],
};

const pageBody = {
  events: [
    {
      id: "evt_2",
      scenario: "retry",
      sentAt: at,
      verdict: "wrong",
      finding: "94 s late",
    },
  ],
  next: "evt_2",
};

const eventBody = {
  id: "evt_A-1",
  scenario: "steady",
  expects: "Delivered once, within a minute.",
  sentAt: at,
  source: "acme",
  requestId: null,
  deadline: at,
  checkedAt: null,
  verdict: "open",
  finding: null,
  steps: [],
};

type Answer =
  { readonly status: number; readonly body: unknown } | "unreachable" | "never";

/** A canary that answers each request with `answer`, and what it was sent. */
const fake = (answer: (url: URL) => Answer) => {
  const sent: Array<{
    readonly url: URL;
    readonly request: HttpClientRequest.HttpClientRequest;
  }> = [];
  const client = HttpClient.make((request, url) => {
    sent.push({ url, request });
    const given = answer(url);
    if (given === "never") {
      return Effect.never;
    }
    if (given === "unreachable") {
      return Effect.fail(
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({
            request,
            cause: new Error("connection refused"),
          }),
        }),
      );
    }
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(
          typeof given.body === "string"
            ? given.body
            : JSON.stringify(given.body),
          {
            status: given.status,
            headers: { "content-type": "application/json" },
          },
        ),
      ),
    );
  });
  return {
    sent,
    layer: Canary.Canary.layer(settings).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
    ),
  };
};

const answering = (status: number, body: unknown) =>
  fake(() => ({ status, body }));

/** The failure a read ended with, which must be one. */
const failureOf = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.flatMap(Effect.result(effect), (result) =>
    Result.isFailure(result)
      ? Effect.succeed(result.failure)
      : Effect.die("expected a failure"),
  );

const eventId = CanaryEventId.make("evt_A-1");

describe("Canary.settingsOf", () => {
  const read = (url: string | undefined, secret: string | undefined) =>
    Canary.settingsOf({
      url: Option.fromUndefinedOr(url),
      token: Option.map(Option.fromUndefinedOr(secret), Redacted.make),
    });

  it.effect("neither, or both empty, is no canary", () =>
    Effect.sync(() => {
      expect(read(undefined, undefined)).toEqual(Result.succeed(Option.none()));
      expect(read("", "")).toEqual(Result.succeed(Option.none()));
      expect(read(" ", undefined)).toEqual(Result.succeed(Option.none()));
    }),
  );

  it.effect("one without the other names what is missing", () =>
    Effect.sync(() => {
      const noToken = read(origin, "");
      const noUrl = read(undefined, token);
      expect(Result.isFailure(noToken) && noToken.failure).toContain(
        "DURABLEHOOKS_CANARY_URL is set and DURABLEHOOKS_CANARY_TOKEN is not",
      );
      expect(Result.isFailure(noUrl) && noUrl.failure).toContain(
        "DURABLEHOOKS_CANARY_TOKEN is set and DURABLEHOOKS_CANARY_URL is not",
      );
    }),
  );

  it.effect("only https will do, but to this machine", () =>
    Effect.sync(() => {
      for (const url of [
        "http://canary.example.test",
        "http://192.168.1.20:4500",
        "http://localhost.example.test",
      ]) {
        const refused = read(url, token);
        expect(Result.isFailure(refused) && refused.failure).toContain(
          "http:// only to localhost or 127.0.0.1",
        );
      }
      for (const url of [
        "https://canary.example.test",
        "https://canary.example.test/",
        "http://localhost:4500",
        "http://127.0.0.1:4500",
      ]) {
        expect(Result.isSuccess(read(url, token))).toBe(true);
      }
    }),
  );

  it.effect("the URL is an origin, kept without its slash", () =>
    Effect.sync(() => {
      const settled = read("https://canary.example.test/", token);
      expect(
        Result.isSuccess(settled) &&
          Option.map(settled.success, (canary) => canary.url),
      ).toEqual(Option.some("https://canary.example.test"));
      for (const url of [
        "canary.example.test",
        "https://canary.example.test/report",
        "https://canary.example.test?x=1",
        "https://user:pass@canary.example.test",
        "ftp://canary.example.test",
      ]) {
        expect(Result.isFailure(read(url, token))).toBe(true);
      }
    }),
  );

  it.effect("no reason given carries the token", () =>
    Effect.sync(() => {
      for (const result of [
        read(undefined, token),
        read("http://canary.example.test", token),
        read("nonsense", token),
      ]) {
        expect(Result.isFailure(result) && result.failure).not.toContain(token);
      }
    }),
  );
});

describe("Canary", () => {
  it.effect(
    "with no settings, the report is null and there are no events",
    () =>
      Effect.gen(function* () {
        const canary = yield* Canary.Canary;
        const reading = yield* canary.report;
        const events = yield* failureOf(canary.events({}));
        const event = yield* failureOf(canary.event(eventId));

        expect(reading.report).toBeNull();
        expect(events._tag).toBe("CanaryNotConfigured");
        expect(event._tag).toBe("CanaryNotConfigured");
      }).pipe(
        Effect.provide(
          Canary.Canary.layer(Option.none()).pipe(
            Layer.provide(
              Layer.succeed(
                HttpClient.HttpClient,
                HttpClient.make(() => Effect.die("nothing is sent")),
              ),
            ),
          ),
        ),
      ),
  );

  it.effect(
    "reads the report, with the token as a bearer and nothing else",
    () => {
      const canary = answering(200, reportBody);
      return Effect.gen(function* () {
        const reading = yield* (yield* Canary.Canary).report;

        expect(reading.report?.sent).toBe(3);
        expect(reading.report?.target.environmentId).toBe("env_1");
        expect(canary.sent).toHaveLength(1);
        const [only] = canary.sent;
        expect(only?.request.method).toBe("GET");
        expect(only?.url.toString()).toBe(`${origin}/report`);
        expect({ ...only?.request.headers }).toEqual({
          authorization: `Bearer ${token}`,
        });
      }).pipe(Effect.provide(canary.layer));
    },
  );

  it.effect("passes a page's query on", () => {
    const canary = answering(200, pageBody);
    return Effect.gen(function* () {
      const page = yield* (yield* Canary.Canary).events({
        limit: 10,
        before: CanaryEventId.make("evt_5"),
        scenario: "retry",
        verdict: "wrong",
      });

      expect(page.next).toBe(CanaryEventId.make("evt_2"));
      const url = canary.sent[0]?.url;
      expect(url?.pathname).toBe("/events");
      expect(Object.fromEntries(url?.searchParams ?? [])).toEqual({
        limit: "10",
        before: "evt_5",
        scenario: "retry",
        verdict: "wrong",
      });
    }).pipe(Effect.provide(canary.layer));
  });

  it.effect("asks for an event by its id, as given", () => {
    const canary = answering(200, eventBody);
    return Effect.gen(function* () {
      const event = yield* (yield* Canary.Canary).event(eventId);

      expect(event.id).toBe(eventId);
      expect(canary.sent[0]?.url.pathname).toBe("/events/evt_A-1");
    }).pipe(Effect.provide(canary.layer));
  });

  it.effect("passes the canary's CanaryEventNotFound on", () => {
    const canary = answering(404, {
      _tag: "CanaryEventNotFound",
      eventId: "evt_A-1",
    });
    return Effect.gen(function* () {
      const failure = yield* failureOf((yield* Canary.Canary).event(eventId));
      expect(failure).toMatchObject({
        _tag: "CanaryEventNotFound",
        eventId: "evt_A-1",
      });
    }).pipe(Effect.provide(canary.layer));
  });

  it.effect("a 401 is refused, with its body or without", () =>
    Effect.gen(function* () {
      for (const body of [
        { _tag: "CanaryUnauthorized", message: "No." },
        "not json",
      ]) {
        const canary = answering(401, body);
        const failure = yield* failureOf(
          Effect.flatMap(Canary.Canary, (reader) => reader.report).pipe(
            Effect.provide(canary.layer),
          ),
        );
        expect(failure).toMatchObject({
          _tag: "CanaryUnreadable",
          reason: "refused",
        });
        expect(failure.message).toContain("DURABLEHOOKS_CANARY_TOKEN");
      }
    }),
  );

  it.effect("a 5xx, or no answer at all, is unreachable", () =>
    Effect.gen(function* () {
      for (const canary of [
        answering(503, { _tag: "CanaryUnavailable", message: "Busy." }),
        answering(500, "oops"),
        answering(502, ""),
        fake(() => "unreachable"),
      ]) {
        const failure = yield* failureOf(
          Effect.flatMap(Canary.Canary, (reader) => reader.events({})).pipe(
            Effect.provide(canary.layer),
          ),
        );
        expect(failure).toMatchObject({
          _tag: "CanaryUnreadable",
          reason: "unreachable",
        });
      }
    }),
  );

  it.effect(
    "a canary that does not answer within 10 seconds is unreachable",
    () => {
      const canary = fake(() => "never");
      return Effect.gen(function* () {
        const fiber = yield* Effect.flatMap(
          Canary.Canary,
          (reader) => reader.report,
        ).pipe(Effect.provide(canary.layer), Effect.forkChild);
        yield* TestClock.adjust("9 seconds");
        expect(fiber.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust("1 second");
        const failure = yield* failureOf(Fiber.join(fiber));

        expect(failure).toMatchObject({
          _tag: "CanaryUnreadable",
          reason: "unreachable",
        });
        expect(failure.message).toContain("within 10 seconds");
      });
    },
  );

  it.effect(
    "a body that never finishes is cut off at 10 seconds, its request aborted",
    () => {
      const signals: Array<AbortSignal> = [];
      const client = HttpClient.make((request, _url, signal) => {
        signals.push(signal);
        // The status and headers arrive; the body never ends.
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(new ReadableStream({ start: () => {} }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          ),
        );
      });
      return Effect.gen(function* () {
        const fiber = yield* Effect.flatMap(
          Canary.Canary,
          (reader) => reader.report,
        ).pipe(
          Effect.provide(
            Canary.Canary.layer(settings).pipe(
              Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
            ),
          ),
          Effect.forkChild,
        );
        yield* TestClock.adjust("9 seconds");
        expect(fiber.pollUnsafe()).toBeUndefined();
        expect(signals[0]?.aborted).toBe(false);
        yield* TestClock.adjust("1 second");
        const failure = yield* failureOf(Fiber.join(fiber));

        expect(failure).toMatchObject({
          _tag: "CanaryUnreadable",
          reason: "unreachable",
        });
        expect(failure.message).toContain("within 10 seconds");
        expect(signals).toHaveLength(1);
        expect(signals[0]?.aborted).toBe(true);
      });
    },
  );

  it.effect(
    "an answer that does not decode, or any other status, is unreadable",
    () =>
      Effect.gen(function* () {
        for (const canary of [
          answering(200, { ...reportBody, sent: "three" }),
          answering(200, "<html>"),
          answering(404, "Not Found"),
          answering(418, {}),
          answering(302, ""),
        ]) {
          const failure = yield* failureOf(
            Effect.flatMap(Canary.Canary, (reader) => reader.report).pipe(
              Effect.provide(canary.layer),
            ),
          );
          expect(failure).toMatchObject({
            _tag: "CanaryUnreadable",
            reason: "unreadable",
          });
        }
      }),
  );

  it.effect("no failure says the token, or what the canary answered", () =>
    Effect.gen(function* () {
      for (const canary of [
        answering(401, `bad token ${token}`),
        answering(500, `stack trace ${token}`),
        answering(200, `{"echo":"${token}"}`),
        fake(() => "unreachable"),
      ]) {
        const failure = yield* failureOf(
          Effect.flatMap(Canary.Canary, (reader) => reader.report).pipe(
            Effect.provide(canary.layer),
          ),
        );
        expect(JSON.stringify(failure)).not.toContain(token);
        expect(failure.message).not.toContain("stack trace");
      }
    }),
  );
});
