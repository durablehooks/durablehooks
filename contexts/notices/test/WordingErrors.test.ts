/**
 * What the error notices say: a new error names its Worker, its kind, its
 * message as code and how many times; one with no message names where it
 * happened; a flood lists the most frequent and how many more, and its
 * text, which a screen reader reads, names each kind; the roll-up
 * names the busiest in its first line and lists them all. Everything is
 * escaped, and a backtick in a message cannot end its code early.
 */
import { describe, expect, test } from "bun:test";
import { DateTime } from "effect";
import { ErrorGroup } from "../src/domain/ErrorGroups.ts";
import { ErrorSample } from "../src/domain/ErrorTrace.ts";
import { Facts } from "../src/domain/Facts.ts";
import {
  channelOf,
  ErrorsRolledUp,
  ErrorsSeen,
  NewErrors,
} from "../src/domain/Notice.ts";
import { Context, Section } from "../src/domain/SlackMessage.ts";
import { messageOf } from "../src/domain/Wording.ts";

const at = DateTime.makeUnsafe("2026-12-01T10:04:00Z");

const group = (
  worker: string,
  kind: string,
  message: string | null,
  count: number,
  where: string | null = "GET /v1/workspaces",
) =>
  new ErrorGroup({
    signature: "0123456789abcdef",
    sample: new ErrorSample({ worker, kind, where, message }),
    count,
  });

describe("a new error", () => {
  test("names the Worker, the kind, the message and how many times", () => {
    const message = messageOf(
      new NewErrors({
        groups: [
          group(
            "api",
            "HTTP 503",
            "a store was unavailable: PersistenceError",
            3,
          ),
        ],
        more: 0,
        at,
      }),
      Facts.none,
    );
    expect(message.text).toBe(
      "New error in api: HTTP 503 `a store was unavailable: PersistenceError` (3 times)",
    );
    expect(message.blocks.at(-1)).toEqual(
      new Context({
        elements: [
          "on `GET /v1/workspaces` · signature `0123456789abcdef` · said again in the hourly roll-up while it keeps happening · 2026-12-01 10:04 UTC",
        ],
      }),
    );
  });

  test("with no message, names where it happened", () => {
    expect(
      messageOf(
        new NewErrors({
          groups: [
            group("ingest", "HTTP 503", null, 1, "POST /in/k3v8/stripe"),
          ],
          more: 0,
          at,
        }),
        Facts.none,
      ).text,
    ).toBe("New error in ingest: HTTP 503 on `POST /in/k3v8/stripe` (1 time)");
  });

  test("escapes what it quotes, and a backtick cannot end the code", () => {
    const text = messageOf(
      new NewErrors({
        groups: [group("api", "exception", "Error: <!channel> & `rm`", 1)],
        more: 0,
        at,
      }),
      Facts.none,
    ).text;
    expect(text).toBe(
      "New error in api: exception `Error: &lt;!channel&gt; &amp; 'rm'` (1 time)",
    );
  });
});

describe("a flood of new errors", () => {
  test("lists the most frequent, and how many more", () => {
    const message = messageOf(
      new NewErrors({
        groups: [
          group("api", "HTTP 503", "a store was unavailable", 40),
          group("ingest", "HTTP 503", null, 12, "POST /in/k3v8/stripe"),
        ],
        more: 9,
        at,
      }),
      Facts.none,
    );
    // The text, which a screen reader reads in place of the blocks, names
    // each kind after the headline; the blocks keep the headline alone.
    expect(message.text).toBe(
      "11 new errors at once, in api, ingest; the most frequent: api HTTP 503 `a store was unavailable` (40 times); ingest HTTP 503 on `POST /in/k3v8/stripe` (12 times); and 9 more",
    );
    expect(message.blocks[0]).toEqual(
      new Section({
        text: "11 new errors at once, in api, ingest; the most frequent:",
      }),
    );
    expect(message.blocks[1]).toEqual(
      new Section({
        text: [
          "• api: HTTP 503 `a store was unavailable`, 40 times",
          "• ingest: HTTP 503 on `POST /in/k3v8/stripe`, 12 times",
          "…and 9 more",
        ].join("\n"),
      }),
    );
  });
});

describe("two new errors in one Worker", () => {
  test("its text names each kind, not the Worker alone", () => {
    const message = messageOf(
      new NewErrors({
        groups: [
          group("api", "HTTP 503", "a store was unavailable", 5),
          group("api", "TypeError", "x is undefined", 2),
        ],
        more: 0,
        at,
      }),
      Facts.none,
    );
    expect(message.text).toBe(
      "2 new errors at once, in api; the most frequent: api HTTP 503 `a store was unavailable` (5 times); api TypeError `x is undefined` (2 times)",
    );
  });
});

describe("two new errors of one kind in one Worker", () => {
  test("its text tells them apart by their messages", () => {
    const message = messageOf(
      new NewErrors({
        groups: [
          group("api", "exception", "TypeError: x is undefined", 3),
          group("api", "exception", "RangeError: invalid date", 3),
        ],
        more: 0,
        at,
      }),
      Facts.none,
    );
    expect(message.text).toBe(
      "2 new errors at once, in api; the most frequent: api exception `TypeError: x is undefined` (3 times); api exception `RangeError: invalid date` (3 times)",
    );
  });
});

describe("the roll-up", () => {
  test("names the busiest three in its first line and lists them all", () => {
    const message = messageOf(
      new ErrorsRolledUp({
        groups: [
          group("api", "HTTP 503", "PersistenceError: D1_ERROR", 214),
          group("ingest", "HTTP 503", null, 41, "POST /in/k3v8/stripe"),
          group("dispatcher", "error logged", "dispatch will be retried", 7),
          group("meter", "exception", "TypeError: x", 2),
        ],
        more: 0,
        at,
      }),
      Facts.none,
    );
    expect(message.text).toBe(
      "Still happening in the last hour: api HTTP 503 `PersistenceError: D1_ERROR` 214 times; ingest HTTP 503 on `POST /in/k3v8/stripe` 41 times; dispatcher error logged `dispatch will be retried` 7 times; and 1 more",
    );
    expect(message.blocks[1]).toEqual(
      new Section({
        text: [
          "• api: HTTP 503 `PersistenceError: D1_ERROR`, 214 times",
          "• ingest: HTTP 503 on `POST /in/k3v8/stripe`, 41 times",
          "• dispatcher: error logged `dispatch will be retried`, 7 times",
          "• meter: exception `TypeError: x`, 2 times",
        ].join("\n"),
      }),
    );
  });

  test("in an error's own thread, says only how many more times", () => {
    const one = group("api", "HTTP 503", "PersistenceError: D1_ERROR", 142);
    const message = messageOf(
      new ErrorsRolledUp({
        groups: [one],
        more: 0,
        at,
        thread: "error:0123456789abcdef",
      }),
      Facts.none,
    );
    expect(message.text).toBe(
      "Still happening: 142 more times in the last hour",
    );
    expect(message.text).not.toContain("PersistenceError");
    // Several in one thread (a flood's) are listed, as at the top level.
    expect(
      messageOf(
        new ErrorsRolledUp({
          groups: [one, group("api", "HTTP 500", "TypeError: x", 2)],
          more: 0,
          at,
          thread: "error:0123456789abcdef",
        }),
        Facts.none,
      ).text,
    ).toStartWith("Still happening in the last hour: api HTTP 503");
  });
});

describe("the channel", () => {
  test("every error notice is an alert", () => {
    const groups = [group("api", "HTTP 500", null, 1)];
    expect(channelOf(new ErrorsSeen({ groups, at }))).toBe("alerts");
    expect(channelOf(new NewErrors({ groups, more: 0, at }))).toBe("alerts");
    expect(channelOf(new ErrorsRolledUp({ groups, more: 0, at }))).toBe(
      "alerts",
    );
  });

  test("errors seen, were they ever posted as they are, list what was seen", () => {
    expect(
      messageOf(
        new ErrorsSeen({ groups: [group("api", "HTTP 500", "boom", 2)], at }),
        Facts.none,
      ).text,
    ).toBe("Errors seen in api: api HTTP 500 `boom` (2 times)");
  });
});
