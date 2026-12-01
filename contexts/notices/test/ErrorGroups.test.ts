/**
 * How errors are grouped and when each group is said: a signature that
 * ignores what varies between occurrences but keeps the Worker, the kind
 * and the route apart; groups counted and merged, most first; a flood of
 * new ones as one message; and the hourly roll-up, which says what was
 * counted and forgets what has been silent for its cool-down.
 */
import { describe, expect, test } from "bun:test";
import { DateTime, Duration } from "effect";
import {
  ErrorEntry,
  ErrorGroup,
  errorCooldown,
  floodLimit,
  groupsOf,
  keyOf,
  listed,
  merged,
  newPostsOf,
  normalized,
  rollUpOf,
  signatureOf,
  signatureOfKey,
} from "../src/domain/ErrorGroups.ts";
import { ErrorSample } from "../src/domain/ErrorTrace.ts";

const sample = (overrides: Partial<ErrorSample> = {}) =>
  new ErrorSample({
    worker: "api",
    kind: "HTTP 503",
    where: "GET /v1/environments/env_01JDK3V8Q2Z5X7W9B4N6M0R1TC/deliveries",
    message: "a store was unavailable: PersistenceError: D1_ERROR",
    ...overrides,
  });

const group = (signature: string, count: number, worker = "api") =>
  new ErrorGroup({ signature, sample: sample({ worker }), count });

describe("signatures", () => {
  test("are the same for one error whatever varies between occurrences", () => {
    expect(
      signatureOf(
        sample({
          message:
            "could not reach env_01JDK3V8Q2Z5X7W9B4N6M0R1TC after 3 tries in 120ms",
        }),
      ),
    ).toBe(
      signatureOf(
        sample({
          message:
            "could not reach env_01JDK3V8Q2Z5X7W9B4N6M0R1TD after 4 tries in 98ms",
        }),
      ),
    );
  });

  test("tell the Worker, the kind and the message apart", () => {
    const base = signatureOf(sample());
    expect(signatureOf(sample({ worker: "ingest" }))).not.toBe(base);
    expect(signatureOf(sample({ kind: "HTTP 500" }))).not.toBe(base);
    expect(signatureOf(sample({ message: "something else" }))).not.toBe(base);
  });

  test("group an error with no message by its route, whatever its identifiers", () => {
    const at = (where: string) => signatureOf(sample({ message: null, where }));
    expect(at("POST /in/k3v8q2p4m7x9/stripe")).toBe(
      at("POST /in/x7w9b4n6m0r1/stripe"),
    );
    expect(at("POST /in/k3v8q2p4m7x9/stripe")).not.toBe(
      at("POST /in/k3v8q2p4m7x9/github"),
    );
    expect(at("GET /v1/workspaces")).not.toBe(at("GET /v1/addresses"));
  });

  test("are sixteen hex digits, and a row's key carries one", () => {
    const signature = signatureOf(sample());
    expect(signature).toMatch(/^[0-9a-f]{16}$/);
    expect(keyOf(signature)).toBe(`error:${signature}`);
    expect(signatureOfKey(keyOf(signature))).toBe(signature);
  });

  test("normalizing takes out identifiers, hex, numbers and a path's varying segments", () => {
    expect(
      normalized(
        "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC 550e8400-e29b-41d4-a716-446655440000 deadbeefcafe 42 /in/k3v8q/stripe",
      ),
    ).toBe("<id> <id> <hex> # /in/<x>/stripe");
  });
});

describe("grouping", () => {
  test("counts each signature, keeps its first error, most first", () => {
    const a = sample();
    const b = sample({ worker: "ingest", message: "boom" });
    const groups = groupsOf([b, a, a, a, b, a]);
    expect(groups.map((each) => [each.sample.worker, each.count])).toEqual([
      ["api", 4],
      ["ingest", 2],
    ]);
  });

  test("keeps at most as many as asked", () => {
    const samples = Array.from({ length: 30 }, (_, n) =>
      sample({ message: `error ${"x".repeat(n)}` }),
    );
    expect(groupsOf(samples, 20)).toHaveLength(20);
  });

  test("merging adds the counts of one signature from several notices", () => {
    expect(
      merged([group("a", 2), group("b", 1), group("a", 3)]).map((each) => [
        each.signature,
        each.count,
      ]),
    ).toEqual([
      ["a", 5],
      ["b", 1],
    ]);
  });
});

describe("new errors", () => {
  test("each is a message of its own, up to the flood limit", () => {
    const fresh = Array.from({ length: floodLimit }, (_, n) =>
      group(`s${n}`, n + 1),
    );
    const posts = newPostsOf(fresh);
    expect(posts).toHaveLength(floodLimit);
    expect(
      posts.every((post) => post.groups.length === 1 && post.more === 0),
    ).toBe(true);
    expect(newPostsOf([])).toEqual([]);
  });

  test("past it, one message lists the most frequent and counts the rest", () => {
    const fresh = Array.from({ length: floodLimit + 5 }, (_, n) =>
      group(`s${n}`, n + 1),
    );
    const [post, ...others] = newPostsOf(fresh);
    expect(others).toEqual([]);
    expect(post?.groups).toHaveLength(listed);
    expect(post?.groups[0]?.count).toBe(floodLimit + 5);
    expect(post?.more).toBe(5);
  });
});

describe("the roll-up", () => {
  const now = DateTime.makeUnsafe("2026-12-01T10:10:00Z");
  const ago = (hours: number) =>
    DateTime.subtractDuration(now, Duration.hours(hours));
  const entry = (key: string, pending: number, seenHoursAgo: number) =>
    new ErrorEntry({
      key,
      sample: sample(),
      firstAt: ago(12),
      lastAt: ago(1),
      seenAt: ago(seenHoursAgo),
      pending,
    });

  test("says what was counted since it was last said, most first", () => {
    const plan = rollUpOf(
      [
        entry("error:a", 3, 0),
        entry("error:b", 214, 0),
        entry("error:c", 0, 1),
      ],
      now,
    );
    expect(plan.still.map((each) => [each.signature, each.count])).toEqual([
      ["b", 214],
      ["a", 3],
    ]);
    expect(plan.forget).toEqual([]);
  });

  test("forgets what has been silent for its cool-down, and nothing sooner", () => {
    const hours = Duration.toHours(errorCooldown);
    const plan = rollUpOf(
      [entry("error:old", 0, hours + 1), entry("error:recent", 0, hours - 1)],
      now,
    );
    expect(plan.still).toEqual([]);
    expect(plan.forget).toEqual(["error:old"]);
  });

  test("says an error it cannot read back as what it is known by", () => {
    const plan = rollUpOf(
      [
        new ErrorEntry({
          key: "error:lost",
          sample: null,
          firstAt: now,
          lastAt: now,
          seenAt: now,
          pending: 2,
        }),
      ],
      now,
    );
    expect(plan.still[0]?.sample.worker).toBe("a Worker");
  });
});
