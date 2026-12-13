/** A local test sent with a signature fault passes only when the handler
 * rejects it the way a signature check would, and says what it proved. */
import { describe, expect, test } from "bun:test";
import * as FaultOutcome from "../src/FaultOutcome.ts";

const attempt = (status: number | null) => ({
  at: "2026-12-12T00:00:00.000Z",
  status,
  durationMs: 3,
  error: status === null ? "Connection refused." : null,
});

describe("passed", () => {
  test("without a fault, only a 2xx passes, as before", () => {
    for (const status of [200, 201, 204, 299])
      expect(FaultOutcome.passed(null, status)).toBe(true);
    for (const status of [null, 199, 301, 400, 401, 404, 500])
      expect(FaultOutcome.passed(null, status)).toBe(false);
  });
  test("with a fault, only 400, 401 or 403 passes", () => {
    for (const status of [400, 401, 403])
      expect(FaultOutcome.passed("tampered", status)).toBe(true);
    for (const status of [null, 200, 204, 302, 402, 404, 405, 429, 500, 503])
      expect(FaultOutcome.passed("tampered", status)).toBe(false);
  });
});

describe("note", () => {
  const note = (
    fault: Parameters<typeof FaultOutcome.note>[0]["fault"],
    statuses: ReadonlyArray<number | null>,
    ok: boolean,
    preset: Parameters<typeof FaultOutcome.note>[0]["preset"] = "stripe",
  ) =>
    FaultOutcome.note({
      fault,
      preset,
      attempts: statuses.map(attempt),
      ok,
    });

  test("says nothing of a delivery without a fault", () => {
    expect(note(null, [204], true)).toBeUndefined();
    expect(note(null, [500], false)).toBeUndefined();
  });
  test("a rejection is expected, but not proof: it asks for a control first", () => {
    const said = note("tampered", [401], true);
    expect(said).toContain("401");
    expect(said).toContain("expected");
    expect(said).toContain("2xx");
    // The control is the same input with only the fault removed: a rebuilt
    // trigger drops a body, headers or seed and tests another branch.
    expect(said).toContain("same body, headers and seed");
    expect(said).toContain("only --fault removed");
  });
  test("an acceptance says the handler must verify the signature", () => {
    const said = note("wrong-secret", [204], false);
    expect(said).toContain("Accepted");
    expect(said).toContain("204");
    expect(said).toContain("400, 401 or 403");
  });
  test("an acceptance under a token says the fault changed nothing it checks", () => {
    const said = note("tampered", [200], false, "gitlab");
    expect(said).toContain("does not cover the body");
    expect(said).toContain("--fault unsigned");
  });
  test("any other status or no response is not a pass", () => {
    for (const status of [302, 404, 405, 429, 500]) {
      const said = note("stale", [status], false);
      expect(said).toContain("Expected 400, 401 or 403");
      expect(said).toContain(String(status));
    }
    expect(note("unsigned", [null], false)).toContain("No response");
  });
  test("a rejection saved as a failure by an earlier version asks for a replay", () => {
    const said = note("tampered", [401], false);
    expect(said).toContain("401");
    expect(said).toContain("Replay");
    expect(said).not.toContain("Expected");
  });
  test("a failed repeat explains the copy that failed, not the last one", () => {
    const said = note("tampered", [500, 401], false);
    expect(said).toContain("500");
    expect(said).not.toContain("as expected");
  });
});
