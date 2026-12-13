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
  // Sent as `dh trigger stripe invoice.paid --dev`, with no body, header
  // or seed of its own, so a new trigger of the event sends the same input.
  plain: true,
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
  // A custom body is never rebuilt with another body, so a signed custom
  // source is told to add the fault to the same trigger instead.
  expect(
    pass({
      preset: "standard-webhooks",
      source: "analytics",
      event: "custom",
      plain: false,
    }),
  ).toBeUndefined();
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

test("a faulted pass names its control only for a plain trigger, never a rebuilt one", () => {
  const faulted = (over: Partial<LocalDiagnosis.Facts>) =>
    LocalDiagnosis.diagnose(
      facts({
        ok: true,
        fault: "wrong-secret",
        attempts: [{ status: 401, error: null }],
        ...over,
      }),
    );
  expect(faulted({}).next).toBe("dh trigger stripe invoice.paid --dev");
  // Sent with its own body, headers or seed, or read back from history or
  // by an agent, where they are not known: a rebuilt trigger would test
  // other input, so no command stands in for the control. The fault note
  // says to run the same input with only the fault removed.
  const overridden = faulted({ plain: false });
  expect(overridden.next).toBeUndefined();
  expect(JSON.stringify(overridden)).not.toContain("dh trigger");
  const { plain: _, ...unknown } = facts({
    ok: true,
    fault: "wrong-secret",
    attempts: [{ status: 401, error: null }],
  });
  expect(LocalDiagnosis.diagnose(unknown).next).toBeUndefined();
});

test("a pass on overridden input asks for the fault on the same input, never a rebuilt trigger", () => {
  const pass = (over: Partial<LocalDiagnosis.Facts>) =>
    LocalDiagnosis.diagnose(
      facts({
        ok: true,
        plain: false,
        attempts: [{ status: 204, error: null }],
        ...over,
      }),
    );
  for (const over of [
    {},
    { preset: "standard-webhooks" as const, event: "custom" },
    { preset: "gitlab" as const, source: "gitlab", event: "push" },
    { preset: null },
  ]) {
    const found = pass(over);
    expect(found.next, JSON.stringify(over)).toBeUndefined();
    expect(found.hint ?? "", JSON.stringify(over)).not.toContain("dh trigger");
    expect(found.hint ?? "", JSON.stringify(over)).toContain("same");
  }
  expect(pass({}).hint).toContain("--fault tampered");
  expect(pass({ preset: "gitlab", source: "gitlab" }).hint).toContain(
    "--fault unsigned",
  );
  expect(pass({ preset: null }).hint).toContain("--repeat 2");
  // An unsigned custom body has no identity a handler could deduplicate on.
  expect(pass({ preset: null, event: "custom" })).toEqual({});
});

test("a failed repeat is explained by the copy that failed, not a later copy that passed", () => {
  const found = LocalDiagnosis.diagnose(
    facts({
      attempts: [
        { status: 503, error: null },
        { status: 204, error: null },
      ],
    }),
  );
  expect(found.hint).toContain("not be ready");
  // The copy that got 204 may already have acted, so a replay is not offered.
  expect(found.hint).toContain("Attempt 2 was accepted with 204");
  expect(found.hint).toContain("may already have acted");
  expect(found.next).toBeUndefined();
});

test("a failure is never followed by a replay once any attempt on it got a 2xx", () => {
  const failed = (over: Partial<LocalDiagnosis.Facts>) =>
    LocalDiagnosis.diagnose(facts({ ok: false, ...over }));
  const cases: ReadonlyArray<Partial<LocalDiagnosis.Facts>> = [
    // A handler that does not verify accepted a wrong secret.
    { fault: "wrong-secret", attempts: [{ status: 204, error: null }] },
    // The same, read back from history or an agent.
    {
      fault: "wrong-secret",
      plain: false,
      attempts: [{ status: 204, error: null }],
    },
    // A rejection, then a replay the handler accepted.
    {
      fault: "tampered",
      attempts: [
        { status: 401, error: null },
        { status: 200, error: null },
      ],
    },
    // A pass in old history, then a replay that failed.
    {
      attempts: [
        { status: 204, error: null },
        { status: 503, error: null },
      ],
    },
    {
      attempts: [
        { status: 204, error: null },
        { status: null, error: "Timed out after 10s." },
      ],
    },
    {
      placeholders: true,
      attempts: [
        { status: 202, error: null },
        { status: 500, error: null },
      ],
    },
  ];
  for (const over of cases) {
    const found = failed(over);
    expect(found.next ?? "", JSON.stringify(over)).not.toContain("dh replay");
    expect(JSON.stringify(found), JSON.stringify(over)).not.toContain(
      "dh replay",
    );
    expect(found.hint, JSON.stringify(over)).toContain(
      "may already have acted",
    );
  }
  // The fault's note already says it was accepted, so the hint does not
  // repeat the status, and the fix stays in the note.
  const accepted = failed(cases[0] ?? {});
  expect(accepted.hint).not.toContain("204");
  // The failing attempt keeps its diagnosis.
  expect(failed(cases[3] ?? {}).hint).toContain("not be ready");
  expect(failed(cases[3] ?? {}).hint).toContain(
    "Attempt 1 was accepted with 204",
  );
  // A command that does not send keeps its place.
  const moved = failed({
    attempts: [
      { status: 204, error: null },
      { status: 404, error: null },
    ],
  });
  expect(moved.next).toBe("dh dev");
  expect(moved.hint).toContain("localhost:3000/billing");
  expect(moved.hint).toContain("may already have acted");
  const refused = failed({
    attempts: [
      { status: 204, error: null },
      { status: null, error: "Connection failed: refused." },
    ],
  });
  expect(refused.next).toBe("dh dev");
  // Without a 2xx, a failure still offers the retry a provider would make.
  expect(failed({}).next).toBe("dh replay " + id);
  expect(failed({}).hint ?? "").not.toContain("may already have acted");
  expect(
    failed({ fault: "wrong-secret", attempts: [{ status: 500, error: null }] })
      .next,
  ).toBe("dh replay " + id);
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
