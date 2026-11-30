/** A canary's report, its events and their steps, as the Canary screens' tests give them. */
import { CanaryReading } from "@durablehooks/api/AdminApi";
import {
  CanaryEvent,
  CanaryEventId,
  CanaryEventSummary,
  CanaryHour,
  CanaryReport,
  CanaryScenario,
  CanaryStep,
  CanaryTarget,
} from "@durablehooks/api/Canary";
import { DateTime } from "effect";
import { environmentId, now } from "./fixtures.ts";

const at = (iso: string) => DateTime.makeUnsafe(iso);

/** The 24 hours to `now`, oldest first, each as `of` says. */
export const hours = (
  of: (index: number) => Partial<ConstructorParameters<typeof CanaryHour>[0]>,
): ReadonlyArray<CanaryHour> =>
  Array.from(
    { length: 24 },
    (_, index) =>
      new CanaryHour({
        from: DateTime.add(now, { hours: index - 24 }),
        sent: 60,
        right: 60,
        open: 0,
        wrong: 0,
        ...of(index),
      }),
  );

export const scenario = (
  overrides: Partial<ConstructorParameters<typeof CanaryScenario>[0]> = {},
): CanaryScenario =>
  new CanaryScenario({
    name: "steady",
    expects: "One attempt, answered 200, within 5 s",
    sent: 1440,
    right: 1438,
    open: 2,
    wrong: 0,
    hours: hours(() => ({})),
    ...overrides,
  });

/** The one hour of `retry` that went wrong: the second to last. */
export const wrongHour = 22;

export const retry = scenario({
  name: "retry",
  expects: "Fails twice, succeeds on attempt 3, each retry inside its wait",
  sent: 1440,
  right: 1431,
  open: 6,
  wrong: 3,
  hours: hours((index) =>
    index === wrongHour
      ? { right: 57, wrong: 3 }
      : index === 23
        ? { right: 54, open: 6 }
        : index === 0
          ? { sent: 0, right: 0 }
          : {},
  ),
});

export const report = (
  overrides: Partial<ConstructorParameters<typeof CanaryReport>[0]> = {},
): CanaryReport =>
  new CanaryReport({
    generatedAt: now,
    target: new CanaryTarget({
      api: "https://api.durablehooks.test",
      environmentId,
    }),
    from: DateTime.add(now, { hours: -24 }),
    until: now,
    lastSentAt: at("2026-11-27T11:59:20Z"),
    lastCheckedAt: at("2026-11-27T11:59:00Z"),
    sent: 13440,
    right: 13404,
    open: 33,
    wrong: 3,
    firstAttemptMillis: { median: 212, p99: 812 },
    repeats: 4,
    scenarios: [scenario(), retry],
    ...overrides,
  });

/** Every scenario right: the report with `retry` as it should be. */
export const allRight = () =>
  report({
    wrong: 0,
    scenarios: [
      scenario(),
      scenario({ name: "fan-out", expects: "Three deliveries" }),
    ],
  });

export const reading = (value: CanaryReport | null) =>
  new CanaryReading({ report: value });

export const eventId = (index: number) =>
  CanaryEventId.make(`evt_01JE4Q${String(index).padStart(2, "0")}7M`);

export const summary = (
  index: number,
  overrides: Partial<ConstructorParameters<typeof CanaryEventSummary>[0]> = {},
): CanaryEventSummary =>
  new CanaryEventSummary({
    id: eventId(index),
    scenario: "retry",
    sentAt: at("2026-11-27T11:00:00Z"),
    verdict: "wrong",
    finding: "Attempt 3 arrived 94 s late",
    ...overrides,
  });

export const step = (
  overrides: Partial<ConstructorParameters<typeof CanaryStep>[0]> = {},
): CanaryStep =>
  new CanaryStep({
    name: "Sent",
    destination: null,
    expected: "accepted",
    expectedFrom: null,
    expectedBy: null,
    saw: "answered 202",
    sawAt: at("2026-11-27T11:00:00Z"),
    said: "req_01JE4Q",
    verdict: "right",
    finding: null,
    ...overrides,
  });

export const wrongEvent = new CanaryEvent({
  id: eventId(1),
  scenario: "retry",
  expects: "Fails twice, succeeds on attempt 3, each retry inside its wait",
  sentAt: at("2026-11-27T11:00:00Z"),
  source: "acme-retry",
  requestId: "req_01JE4Q",
  deadline: at("2026-11-27T11:10:00Z"),
  checkedAt: at("2026-11-27T11:10:05Z"),
  verdict: "wrong",
  finding: "Attempt 3 arrived 94 s late",
  steps: [
    step(),
    step({
      name: "Attempt 1",
      destination: "flaky",
      expected: "Acme answers 500",
      expectedBy: at("2026-11-27T11:00:05Z"),
      saw: "answered 500",
      sawAt: at("2026-11-27T11:00:01Z"),
      said: "failed, 500",
    }),
    step({
      name: "Attempt 3",
      destination: "flaky",
      expected: "Acme answers 200",
      expectedFrom: at("2026-11-27T11:02:33Z"),
      expectedBy: at("2026-11-27T11:03:18Z"),
      saw: "answered 200",
      sawAt: at("2026-11-27T11:04:52Z"),
      said: "succeeded, 200",
      verdict: "wrong",
      finding: "94 s late",
    }),
    step({
      name: "Intact",
      expected: "same body, signature verifies",
      saw: "sha256 matches",
      sawAt: null,
      said: null,
    }),
  ],
});

export const rightEvent = new CanaryEvent({
  ...wrongEvent,
  id: eventId(2),
  verdict: "right",
  finding: null,
  steps: [step()],
});

export const openEvent = new CanaryEvent({
  ...wrongEvent,
  id: eventId(3),
  verdict: "open",
  finding: null,
  checkedAt: null,
  steps: [
    step(),
    step({
      name: "Attempt 1",
      expected: "Acme answers 500",
      saw: null,
      sawAt: null,
      said: null,
      verdict: "open",
    }),
  ],
});
