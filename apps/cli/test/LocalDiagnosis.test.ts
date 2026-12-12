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

test("a 503 says the handler is not ready and suggests reading its answer on a terminal only", () => {
  const found = LocalDiagnosis.diagnose(facts());
  expect(found.hint).toContain("not ready");
  expect(found.next).toBe("dh replay " + id);
  expect(LocalDiagnosis.forTerminal(found.next, facts())).toBe(
    "dh replay " + id + " --response",
  );
});

test("a status whose answer rarely explains it does not suggest reading the answer", () => {
  const gone = facts({ attempts: [{ status: 404, error: null }] });
  const found = LocalDiagnosis.diagnose(gone);
  expect(found.hint).toContain("localhost:3000/billing");
  expect(found.next).toBe("dh dev");
  expect(LocalDiagnosis.forTerminal(found.next, gone)).toBe("dh dev");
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
  expect(unsigned.hint).toContain("--as");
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

test("a pass moves the test on: a duplicate when unsigned, the control after a faulted pass", () => {
  expect(
    LocalDiagnosis.diagnose(
      facts({
        ok: true,
        preset: null,
        attempts: [{ status: 204, error: null }],
      }),
    ).next,
  ).toBe("dh replay " + id);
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
  expect(LocalDiagnosis.forTerminal(found.next, faulted)).toBe(
    "dh replay " + id,
  );
});
