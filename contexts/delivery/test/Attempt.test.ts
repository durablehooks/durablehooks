/**
 * What an attempt's outcome means for its delivery: only a 2xx answer
 * delivers it, and an attempt is only ever of a shape a send can have.
 */
import { describe, expect, test } from "bun:test";
import { DateTime, Schema } from "effect";
import {
  Attempt,
  type AttemptOutcome,
  keptHeaders,
  maxResponseHeaderChars,
  maxResponseHeaders,
  Responded,
  responseStatus,
  succeeded,
  TimedOut,
  Unreachable,
} from "../src/domain/Attempt.ts";
import { AttemptId } from "../src/domain/AttemptId.ts";
import { DeliveryId } from "../src/domain/DeliveryId.ts";

const answered = (status: number) =>
  new Responded({ status, contentType: null, bodyExcerpt: new Uint8Array() });

const attempt = (fields: { number?: number; durationMillis?: number }) =>
  new Attempt({
    id: AttemptId.make("att_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    deliveryId: DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    number: fields.number ?? 1,
    url: "https://example.com/hooks",
    startedAt: DateTime.makeUnsafe("2026-11-26T12:00:00Z"),
    durationMillis: fields.durationMillis ?? 12,
    outcome: answered(200),
  });

describe("Attempt", () => {
  test("only a 2xx answer delivers: 200 to 299, and nothing either side", () => {
    expect(
      [199, 200, 204, 299, 300, 301, 302, 307, 308, 404, 500].map((status) => [
        status,
        succeeded(answered(status)),
      ]),
    ).toEqual([
      [199, false],
      [200, true],
      [204, true],
      [299, true],
      [300, false],
      [301, false],
      [302, false],
      [307, false],
      [308, false],
      [404, false],
      [500, false],
    ]);
  });

  test("no answer delivers nothing, and has no status", () => {
    const unanswered: ReadonlyArray<AttemptOutcome> = [
      new Unreachable({ reason: "connection refused" }),
      new TimedOut({ afterMillis: 30_000 }),
    ];
    for (const outcome of unanswered) {
      expect(succeeded(outcome)).toBe(false);
      expect(responseStatus(outcome)).toBeNull();
    }
    expect(responseStatus(answered(503))).toBe(503);
  });

  test("an answer's status is one HTTP has: 100 to 599", () => {
    for (const status of [100, 599]) {
      expect(answered(status).status).toBe(status);
    }
    for (const status of [0, 99, 600, 200.5]) {
      expect(() => answered(status)).toThrow();
    }
  });

  test("an attempt is counted from one and takes no less than no time", () => {
    expect(attempt({ number: 1, durationMillis: 0 }).number).toBe(1);
    expect(() => attempt({ number: 0 })).toThrow();
    expect(() => attempt({ durationMillis: -1 })).toThrow();
    expect(() => new TimedOut({ afterMillis: -1 })).toThrow();
  });

  test("an outcome's JSON form decodes back to the same outcome", () => {
    const Json = Schema.toCodecJson(Schema.Union([Responded, TimedOut]));
    const outcome = answered(201);

    expect(
      Schema.decodeUnknownSync(Json)(Schema.encodeSync(Json)(outcome)),
    ).toEqual(outcome);
  });
});

describe("what an attempt keeps of a response's headers", () => {
  test("each, in order, by its name in lower case", () => {
    expect(
      keptHeaders([
        ["Content-Type", "application/json"],
        ["retry-after", "120"],
      ]),
    ).toEqual({
      headers: [
        { name: "content-type", value: "application/json" },
        { name: "retry-after", value: "120" },
      ],
      cut: false,
    });
  });

  test("a cookie it sets by name only", () => {
    expect(keptHeaders([["Set-Cookie", "session=secret"]])).toEqual({
      headers: [{ name: "set-cookie", value: null }],
      cut: false,
    });
  });

  test("at most fifty, and says so when there were more", () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, index) => [`x-${index}`, "v"] as const);
    expect(keptHeaders(many(maxResponseHeaders))).toMatchObject({
      cut: false,
    });
    const kept = keptHeaders(many(maxResponseHeaders + 1));
    expect(kept.headers).toHaveLength(maxResponseHeaders);
    expect(kept.cut).toBe(true);
  });

  test("8 KB of names and values in all, the last value cut to fit", () => {
    const big = "x".repeat(5000);
    const kept = keptHeaders([
      ["first", big],
      ["second", big],
      ["third", "never reached"],
    ]);
    expect(kept.cut).toBe(true);
    expect(kept.headers.map((header) => header.name)).toEqual([
      "first",
      "second",
    ]);
    const size = kept.headers.reduce(
      (sum, header) => sum + header.name.length + (header.value?.length ?? 0),
      0,
    );
    expect(size).toBe(maxResponseHeaderChars);
  });
});
