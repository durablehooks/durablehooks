/** What a local result tells a person to do next. The commands are what
 * someone hears read out, so each case names the one command expected. */
import { expect, test } from "bun:test";
import * as LocalDiagnosis from "../src/LocalDiagnosis.ts";

const id = "dev_00000000-0000-4000-8000-000000000000";
const facts = (
  over: Partial<LocalDiagnosis.Facts> = {},
): LocalDiagnosis.Facts => ({
  id,
  source: "stripe",
  event: "invoice.paid",
  to: "http://localhost:3000/billing",
  preset: "stripe",
  fault: null,
  ok: false,
  attempts: [{ status: 503, error: null }],
  ...over,
});

test("a 503 says the handler is not ready and points at its logs, not at another send", () => {
  const found = LocalDiagnosis.diagnose(facts());
  expect(found.hint).toContain("not be ready");
  expect(found.hint).toContain("logs");
  // The replay is the retry once the handler is ready. It runs the
  // handler again, so it is never offered as the way to read why.
  expect(found.next).toBe("dh replay " + id);
});

test("a missing route asks for the right address", () => {
  const gone = facts({ attempts: [{ status: 404, error: null }] });
  const found = LocalDiagnosis.diagnose(gone);
  expect(found.hint).toContain("localhost:3000/billing");
  expect(found.next).toBe("dh dev");
});

test("a refused signature points at the key for a signed source and the preset for an unsigned one", () => {
  const signed = LocalDiagnosis.diagnose(
    facts({ attempts: [{ status: 401, error: null }] }),
  );
  expect(signed.hint).toContain("development key");
  expect(signed.next).toBe("dh dev");
  const unsigned = LocalDiagnosis.diagnose(
    facts({ preset: null, attempts: [{ status: 401, error: null }] }),
  );
  expect(unsigned.hint).toContain(
    "dh dev stripe --as <preset> --to localhost:3000/billing.",
  );
  expect(unsigned.hint).not.toContain("skip");
  expect(signed.hint).not.toContain("refused the signature");
  const limited = LocalDiagnosis.diagnose(
    facts({ attempts: [{ status: 429, error: null }] }),
  );
  expect(limited.hint).not.toContain("Exempt");
});

test("the latest attempt decides, so a fixed handler is not told about an earlier failure", () => {
  const fixed = LocalDiagnosis.diagnose(
    facts({
      ok: true,
      attempts: [
        { status: 503, error: null },
        { status: 200, error: null },
      ],
    }),
  );
  expect(fixed.hint).toBeUndefined();
  expect(fixed.next).toBe(
    "dh trigger stripe invoice.paid --dev --fault tampered",
  );
});

test("a pass is never followed by replaying it, which would run its side effects again", () => {
  const passes: ReadonlyArray<Partial<LocalDiagnosis.Facts>> = [
    { preset: null },
    { preset: null, event: "custom" },
    { preset: "standard-webhooks", source: "analytics", event: "custom" },
    { preset: "stripe" },
    { preset: "gitlab", source: "gitlab", event: "push" },
    { fault: "tampered", attempts: [{ status: 401, error: null }] },
    {
      fault: "tampered",
      event: "custom",
      attempts: [{ status: 401, error: null }],
    },
  ];
  for (const over of passes) {
    const next = LocalDiagnosis.diagnose(
      facts({ ok: true, attempts: [{ status: 204, error: null }], ...over }),
    ).next;
    expect(next ?? "", JSON.stringify(over)).not.toContain("dh replay");
  }
});

test("a pass moves the test on: a stated duplicate when unsigned, a bad signature when signed", () => {
  const pass = (over: Partial<LocalDiagnosis.Facts>) =>
    LocalDiagnosis.diagnose(
      facts({ ok: true, attempts: [{ status: 204, error: null }], ...over }),
    ).next;
  // The duplicate is a new event sent twice, so the command says what it tests.
  expect(pass({ preset: null })).toBe(
    "dh trigger stripe invoice.paid --dev --repeat 2",
  );
  // A custom body is not kept in a command, and an unsigned sample has no
  // identity a handler could deduplicate on.
  expect(pass({ preset: null, event: "custom" })).toBeUndefined();
  // A signed custom source is checked with a sample body: the signature is
  // refused before the body matters.
  expect(
    pass({
      preset: "standard-webhooks",
      source: "analytics",
      event: "custom",
    }),
  ).toBe(
    `dh trigger analytics --dev --data '{"hello":"world"}' --fault tampered`,
  );
  // A token covers no body, so tampering proves nothing for it.
  expect(pass({ preset: "gitlab", source: "gitlab", event: "push" })).toBe(
    "dh trigger gitlab push --dev --fault unsigned",
  );
  expect(
    LocalDiagnosis.diagnose(
      facts({
        ok: true,
        fault: "tampered",
        attempts: [{ status: 401, error: null }],
      }),
    ).next,
  ).toBe("dh trigger stripe invoice.paid --dev");
  // A custom body has no event to send again.
  expect(
    LocalDiagnosis.diagnose(
      facts({
        ok: true,
        fault: "tampered",
        event: "custom",
        attempts: [{ status: 401, error: null }],
      }),
    ).next,
  ).toBeUndefined();
});

test("a connection error or a fault is not explained twice", () => {
  const refused = LocalDiagnosis.diagnose(
    facts({
      attempts: [
        {
          status: null,
          error: "Connection refused. Start the handler and check the port.",
        },
      ],
    }),
  );
  expect(refused).toEqual({ next: "dh replay " + id });
  const faulted = facts({
    fault: "tampered",
    attempts: [{ status: 500, error: null }],
  });
  const found = LocalDiagnosis.diagnose(faulted);
  expect(found.hint).toBeUndefined();
  expect(found.next).toBe("dh replay " + id);
});

test("a pass with placeholders only shows receipt and offers no next test until the body is restored", () => {
  const found = LocalDiagnosis.diagnose(
    facts({
      ok: true,
      placeholders: true,
      attempts: [{ status: 200, error: null }],
    }),
  );
  expect(found.warning).toContain('"[redacted]" placeholders');
  expect(found.warning).toContain("fails the way the original did");
  expect(found.next).toBeUndefined();
});

test("a failure with placeholders keeps its hint and replay, and says they may be the cause", () => {
  const found = LocalDiagnosis.diagnose(facts({ placeholders: true }));
  expect(found.hint).toContain("not be ready");
  expect(found.warning).toContain("may come from them");
  expect(found.next).toBe("dh replay " + id);
});

test("a fault is not warned about placeholders, which leave the signature check unchanged", () => {
  const found = LocalDiagnosis.diagnose(
    facts({
      ok: true,
      fault: "tampered",
      placeholders: true,
      attempts: [{ status: 401, error: null }],
    }),
  );
  expect(found.warning).toBeUndefined();
  expect(found.next).toBe("dh trigger stripe invoice.paid --dev");
});
