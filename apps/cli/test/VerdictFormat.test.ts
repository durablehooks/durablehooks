/**
 * How a request's verdict is told: the word it is marked with, the reason
 * a failed one failed for with its preset's hint, its check step by step,
 * and what `dh send` says of one held or delivered anyway, wrapped as
 * docs/signatures.md shows it. A check is read the same whether the API
 * typed it or the change log carried it as JSON.
 */
import { describe, expect, test } from "bun:test";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import {
  Check,
  failed,
  HeaderFound,
  HeaderRead,
  SignatureMatched,
  verified,
} from "@durablehooks/signatures/domain/Check";
import {
  NoMatch,
  NoSecret,
} from "@durablehooks/signatures/domain/FailureReason";
import { KeyLabel } from "@durablehooks/signatures/domain/KeyLabel";
import { Option, Schema } from "effect";
import * as VerdictFormat from "../src/VerdictFormat.ts";

const key = new KeyLabel({ lastFour: "9f2c", standing: "current" });

const noMatch = failed(
  [
    new HeaderFound({ header: "stripe-signature", passed: true }),
    new HeaderRead({
      header: "stripe-signature",
      reading: "signature",
      passed: true,
      count: 1,
    }),
    new SignatureMatched({
      compared: "signature",
      passed: false,
      matched: null,
      tried: [key],
    }),
  ],
  new NoMatch({ compared: "signature", tried: [key] }),
);

const passed = verified(
  [new HeaderFound({ header: "stripe-signature", passed: true })],
  key,
);

/** A check as the change log carries it: its JSON. */
const asJson = (check: Check) =>
  Schema.encodeSync(Schema.toCodecJson(Check))(check);

const verdict = (
  status: "verified" | "failed",
  mode: "enforce" | "report",
  check: Check,
  scheme = "stripe",
) =>
  new Verification({
    status,
    mode,
    reason: status === "failed" ? "NoMatch" : null,
    scheme,
    check: asJson(check),
  });

describe("VerdictFormat.mark", () => {
  test("verified, held, failed (delivered), and nothing when not checked", () => {
    expect(VerdictFormat.mark(verdict("verified", "enforce", passed))).toBe(
      "verified",
    );
    expect(VerdictFormat.mark(verdict("failed", "enforce", noMatch))).toBe(
      "held",
    );
    expect(VerdictFormat.mark(verdict("failed", "report", noMatch))).toBe(
      "failed (delivered)",
    );
    expect(VerdictFormat.mark(null)).toBeUndefined();
    expect(VerdictFormat.listSuffix(null)).toBe("");
  });
});

describe("VerdictFormat.reasonSentence", () => {
  test("a failed check's reason, with the preset's hint, from JSON or typed", () => {
    const fromJson = VerdictFormat.reasonSentence(
      verdict("failed", "enforce", noMatch),
    );
    const typed = VerdictFormat.reasonSentence({
      scheme: "stripe",
      check: noMatch,
    });
    expect(fromJson).toEqual(typed);
    expect(Option.getOrThrow(fromJson)).toBe(
      "No signature matched the secret ending 9f2c. Each Stripe endpoint has its own secret, test mode and live mode differ, and `stripe listen` signs with a secret of its own.",
    );
  });

  test("a pattern written out has no hint; a verified check, no reason", () => {
    expect(
      VerdictFormat.reasonSentence({ scheme: "hmac", check: noMatch }),
    ).toEqual(Option.some("No signature matched the secret ending 9f2c."));
    expect(
      VerdictFormat.reasonSentence({ scheme: "stripe", check: passed }),
    ).toEqual(Option.none());
    expect(
      VerdictFormat.reasonSentence({ scheme: "stripe", check: { odd: 1 } }),
    ).toEqual(Option.none());
  });
});

describe("VerdictFormat.tailSuffix", () => {
  test("says a held one is held and why, and a verified one is verified", () => {
    expect(
      VerdictFormat.tailSuffix(
        verdict("failed", "enforce", failed([], new NoSecret())),
      ),
    ).toBe("  held: The source verifies and has no secret.");
    expect(
      VerdictFormat.tailSuffix(verdict("verified", "enforce", passed)),
    ).toBe("  verified");
    expect(VerdictFormat.tailSuffix(null)).toBe("");
  });
});

describe("VerdictFormat.heldAtIngest", () => {
  test("is the line, the reason and the preset's hint, wrapped as the doc shows", () => {
    expect(
      VerdictFormat.heldAtIngest("req_01J", {
        scheme: "stripe",
        check: asJson(noMatch),
      }),
    ).toBe(
      [
        "Ingest answered 401: held as req_01J",
        "  x  No signature matched the secret ending 9f2c.",
        "     Each Stripe endpoint has its own secret, test mode and live mode differ,",
        "     and `stripe listen` signs with a secret of its own.",
        "Once its source's secret is right, check it again: `dh requests verify req_01J`.",
      ].join("\n"),
    );
  });

  test("when it could not be read, what ingest said and how to read it", () => {
    expect(VerdictFormat.heldUnread("req_01J", "The webhook failed")).toBe(
      [
        "Ingest answered 401: The webhook failed (req_01J).",
        "Read why with `dh requests get req_01J`.",
        "Once its source's secret is right, check it again: `dh requests verify req_01J`.",
      ].join("\n"),
    );
  });
});

describe("VerdictFormat.block", () => {
  test("what became of it, then each step and the verdict", () => {
    expect(
      VerdictFormat.block(verdict("failed", "enforce", noMatch, "hmac")),
    ).toBe(
      [
        "Verification: held, not delivered, because it failed.",
        "",
        "  ok  Found stripe-signature.",
        "  ok  Read 1 signature in stripe-signature.",
        "  x   No signature matched the secret ending 9f2c.",
        "",
        "  Not verified as hmac. No signature matched the secret ending 9f2c.",
      ].join("\n"),
    );
    expect(
      VerdictFormat.block(verdict("verified", "report", passed)).split("\n")[0],
    ).toBe("Verification: verified.");
  });
});

describe("VerdictFormat.wrap", () => {
  test("keeps every line within the width, words whole", () => {
    const text = "word ".repeat(40).trim();
    const lines = VerdictFormat.wrap(text, "  x  ", "     ").split("\n");
    expect(lines.every((line) => line.length <= 80)).toBe(true);
    expect(lines[0]?.startsWith("  x  word")).toBe(true);
    expect(lines[1]?.startsWith("     word")).toBe(true);
  });
});
