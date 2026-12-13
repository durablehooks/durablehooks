/** What `dh fixtures capture` tells a developer to do next, worked out from
 * the stored verdict and local setup. Never use a sender's body or header values. No hint ever says to turn a
 * signature check off, and a successful capture does not imply a failed delivery. */
import { expect, test } from "bun:test";
import * as CaptureHint from "../src/CaptureHint.ts";
import { selectCommand } from "../src/DevelopmentProject.ts";

const facts = (over: Partial<CaptureHint.Facts> = {}): CaptureHint.Facts => ({
  source: "billing",
  name: "regression",
  requestId: "req_01M8F9MCJBW473FFFN7ETJA5S0",
  target: "-e env_01M8F9MCJBW473FFFN7ETJA5S0 --local",
  verification: { status: "verified", scheme: "stripe" },
  local: undefined,
  placeholders: true,
  ...over,
});
const text = (found: CaptureHint.Hint) => found.hints.join("\n");
/** Words that would tell someone to stop verifying to get a pass. */
const unsafe = /skip|unsigned|disable|turn off|without (a )?signature/i;

test("a Stripe alias is told to sign as Stripe, restore the masked values and reproduce the original failure", () => {
  const found = CaptureHint.make(facts());
  expect(found.checkedAs).toBe("stripe");
  expect(found.verification).toBe("verified");
  expect(text(found)).toContain(
    "dh dev billing --as stripe --to localhost:8080/hook",
  );
  expect(text(found)).toContain("type and action");
  expect(text(found)).toContain("If investigating a failure");
  expect(text(found)).not.toContain("original error");
  expect(found.hints.at(-1)).toBe("Then: dh trigger billing regression --dev");
  // A built-in event would pass on another code path.
  expect(text(found)).not.toContain("payment_intent");
});

test("an unsigned local target gets a runnable command, and one already signing that way is not selected again", () => {
  const unsigned = CaptureHint.make(
    facts({ local: { to: "http://127.0.0.1:3000/hook", preset: null } }),
  );
  expect(unsigned.hints[0]).toBe(
    "Verified as stripe when received. Sign local sends the same way: dh dev billing --as stripe --to 127.0.0.1:3000/hook",
  );
  const ready = CaptureHint.make(
    facts({ local: { to: "http://127.0.0.1:3000/hook", preset: "stripe" } }),
  );
  expect(ready.hints[0]).toBe(
    "Verified as stripe when received. Local sends for billing are signed as stripe.",
  );
  expect(text(ready)).not.toContain("dh dev");
});

test("a source named after its preset is selected without --as", () => {
  const found = CaptureHint.make(
    facts({
      source: "stripe",
      verification: { status: "failed", scheme: "stripe" },
    }),
  );
  expect(found.hints[0]).toBe(
    "Failed its stripe check when received. Sign local sends the same way: dh dev stripe --to localhost:8080/hook",
  );
});

test("a custom check is signed with the sender's own helper and stays enabled", () => {
  for (const scheme of ["hmac", "token", "basic"] as const) {
    const found = CaptureHint.make(
      facts({ verification: { status: "verified", scheme } }),
    );
    expect(found.checkedAs).toBe(scheme);
    expect(found.hints[0]).toBe(
      "Checked by a custom " +
        scheme +
        " check when received, which dh dev cannot sign. Sign local sends with the sender's own signing helper and a synthetic secret, and keep verification enabled.",
    );
    expect(text(found)).not.toContain("--as " + scheme);
    expect(text(found)).not.toMatch(unsafe);
    expect(text(found)).toContain("synthetic event header");
  }
});

test("an unchecked request is never given a scheme from its source's name, or told to send unsigned", () => {
  const found = CaptureHint.make(
    facts({ source: "stripe", verification: null }),
  );
  expect(found.checkedAs).toBeNull();
  expect(found.verification).toBeNull();
  expect(found.hints[0]).toContain("Not checked when received.");
  expect(text(found)).not.toContain("--as stripe");
  expect(text(found)).not.toMatch(unsafe);
});

test("a generic unchecked request does not require a signing preset or a previous error", () => {
  const hint = CaptureHint.make(
    facts({ source: "analytics", verification: null }),
  );
  expect(text(hint)).toContain("dh dev analytics --to localhost:8080/hook");
  expect(text(hint)).not.toMatch(/<preset>|original error/);
  expect(hint.hints.at(-1)).toBe("Then: dh trigger analytics regression --dev");
});

test("a scheme this dh does not know is not repeated or guessed", () => {
  const found = CaptureHint.make(
    facts({ verification: { status: "verified", scheme: "future-preset" } }),
  );
  expect(found.checkedAs).toBeNull();
  expect(found.verification).toBe("verified");
  expect(text(found)).not.toContain("future-preset");
  expect(found.hints[0]).toContain("scheme this dh does not know");
});

test("providers that name the event in a header are told to add a synthetic one", () => {
  const headers = {
    github: "x-github-event",
    gitlab: "x-gitlab-event",
    shopify: "x-shopify-topic",
  };
  for (const [scheme, header] of Object.entries(headers)) {
    const found = CaptureHint.make(
      facts({ verification: { status: "verified", scheme } }),
    );
    expect(found.hints.at(-1)).toContain(" --dev -H '" + header + ": ");
  }
});

test("a body masked only to numbers is still told they read 0", () => {
  const found = CaptureHint.make(facts({ placeholders: false }));
  expect(text(found)).not.toContain("[redacted]");
  expect(text(found)).toContain("Masked numbers read 0.");
  expect(text(found)).not.toContain("A 2xx counts only after");
});

test("the timeline keeps the capture's API, and an API that cannot be shown is not echoed", () => {
  const hosted = CaptureHint.make(
    facts({ target: "-e env_01M8F9MCJBW473FFFN7ETJA5S0" }),
  );
  expect(text(hosted)).toContain(
    "dh timeline req_01M8F9MCJBW473FFFN7ETJA5S0 --summary -e env_01M8F9MCJBW473FFFN7ETJA5S0\n",
  );
  const hidden = CaptureHint.make(facts({ target: undefined }));
  expect(text(hidden)).toContain(
    "Review the original request: dh timeline req_01M8F9MCJBW473FFFN7ETJA5S0 --summary on the API you captured from.",
  );
  expect(text(hidden)).not.toContain(" -e ");
});

/** How a POSIX shell splits a suggested command. */
const words = (command: string) =>
  Bun.spawnSync(["sh", "-c", "printf '%s\\0' " + command])
    .stdout.toString()
    .split("\0")
    .slice(0, -1);

test("a selected address is quoted for the shell, and a plain one is left alone", () => {
  expect(
    selectCommand({
      source: "billing",
      to: "http://localhost:3000/hooks",
      preset: "stripe",
    }),
  ).toBe("dh dev billing --as stripe --to localhost:3000/hooks");
  for (const to of [
    "http://[::1]:3000/hook",
    "http://127.0.0.1:3000/it's here",
    "http://127.0.0.1:3000/a&b;c$(x)",
  ]) {
    const command = selectCommand({ source: "billing", to, preset: null });
    const argv = words(command);
    expect(argv.slice(0, 4)).toEqual(["dh", "dev", "billing", "--to"]);
    expect(argv).toHaveLength(5);
    expect(new URL("http://" + argv[4]).href).toBe(new URL(to).href);
    const hint = CaptureHint.make(facts({ local: { to, preset: null } }));
    expect(hint.hints[0]).toContain(
      command.replace("dh dev billing", "dh dev billing --as stripe"),
    );
  }
});
