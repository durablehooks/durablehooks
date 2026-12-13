/** What `dh fixtures capture` tells a developer to do next, worked out from
 * the stored verdict and the local target alone: never from the source's
 * name, the body or a header the sender chose. */
import { expect, test } from "bun:test";
import * as CaptureHint from "../src/CaptureHint.ts";

const facts = (over: Partial<CaptureHint.Facts> = {}): CaptureHint.Facts => ({
  source: "billing",
  name: "regression",
  requestId: "req_01M8F9MCJBW473FFFN7ETJA5S0",
  environmentId: "env_01M8F9MCJBW473FFFN7ETJA5S0",
  verification: { status: "verified", scheme: "stripe" },
  local: undefined,
  placeholders: true,
  ...over,
});

test("a Stripe alias is told to sign as Stripe, or as the destination signature, then restore the event type", () => {
  const found = CaptureHint.make(facts());
  expect(found.checkedAs).toBe("stripe");
  expect(found.verification).toBe("verified");
  expect(found.hints).toEqual([
    "Verified as stripe when received. Sign local sends the same way: dh dev billing --as stripe --to <address>",
    "If your handler checks the Durablehooks destination signature instead, use --as standard-webhooks.",
    'Replace each "[redacted]" with a synthetic value and check numbers, which read 0. Restore the event type in the body, such as payment_intent.succeeded. Until then a 2xx shows only that the handler received it.',
    "Check the original error first: dh timeline req_01M8F9MCJBW473FFFN7ETJA5S0 --summary -e env_01M8F9MCJBW473FFFN7ETJA5S0",
    "Then: dh trigger billing regression --dev",
  ]);
});

test("an unsigned local target gets a runnable command, and one already signing that way is not selected again", () => {
  const unsigned = CaptureHint.make(
    facts({
      local: {
        to: "http://127.0.0.1:3000/hook",
        preset: null,
      },
    }),
  );
  expect(unsigned.hints[0]).toBe(
    "Verified as stripe when received. Sign local sends the same way: dh dev billing --as stripe --to 127.0.0.1:3000/hook",
  );
  const ready = CaptureHint.make(
    facts({
      local: {
        to: "http://127.0.0.1:3000/hook",
        preset: "stripe",
      },
    }),
  );
  expect(ready.hints[0]).toBe(
    "Verified as stripe when received. Local sends for billing are signed as stripe.",
  );
  expect(ready.hints.join("\n")).not.toContain("dh dev");
});

test("a source named after its preset is selected without --as", () => {
  const found = CaptureHint.make(
    facts({
      source: "stripe",
      verification: { status: "failed", scheme: "stripe" },
    }),
  );
  expect(found.hints[0]).toBe(
    "Failed its stripe check when received. Sign local sends the same way: dh dev stripe --to <address>",
  );
});

test("a custom pattern names the destination signature and never offers --as for the pattern", () => {
  const found = CaptureHint.make(
    facts({ verification: { status: "verified", scheme: "hmac" } }),
  );
  expect(found.checkedAs).toBe("hmac");
  expect(found.hints.slice(0, 2)).toEqual([
    "Checked by a custom hmac check when received. dh dev cannot sign that check.",
    "If your handler checks the Durablehooks destination signature, use dh dev billing --as standard-webhooks --to <address>. Otherwise local sends are unsigned, so skip your hmac check locally.",
  ]);
  expect(found.hints.join("\n")).not.toContain("--as hmac");
  expect(found.hints[2]).toContain(
    "Restore any event type your handler routes on, in the body or with -H.",
  );
});

test("an unchecked request is never given a scheme from its source's name", () => {
  const found = CaptureHint.make(
    facts({ source: "stripe", verification: null }),
  );
  expect(found.checkedAs).toBeNull();
  expect(found.verification).toBeNull();
  expect(found.hints[0]).toBe(
    "Not checked when received, so dh cannot tell which signature your handler expects. Choose one with dh dev stripe --as <preset> --to <address>, or leave local sends unsigned.",
  );
  expect(found.hints.join("\n")).not.toContain("--as stripe");
  expect(found.hints.join("\n")).not.toContain("payment_intent");
});

test("a scheme this dh does not know is not repeated or guessed", () => {
  const found = CaptureHint.make(
    facts({ verification: { status: "verified", scheme: "future-preset" } }),
  );
  expect(found.checkedAs).toBeNull();
  expect(found.verification).toBe("verified");
  expect(found.hints.join("\n")).not.toContain("future-preset");
  expect(found.hints[0]).toBe(
    "Checked by a scheme this dh does not know. Update dh, or choose local signing with dh dev billing --as <preset> --to <address>.",
  );
});

test("a provider that names the event in a header is told which header, since a capture never keeps headers", () => {
  const found = CaptureHint.make(
    facts({ verification: { status: "verified", scheme: "github" } }),
  );
  expect(found.hints[2]).toContain(
    "github names the event in the x-github-event header, which a capture never keeps: add a synthetic one with -H.",
  );
});

test("a fixture without placeholders is not told to replace any", () => {
  const found = CaptureHint.make(facts({ placeholders: false }));
  expect(found.hints.join("\n")).not.toContain("[redacted]");
});
