/** Check consent and the exact queue boundary before any PostHog export. */
import { expect, test } from "bun:test";
import { EnvironmentId, local } from "@durablehooks/kernel/EnvironmentId";
import type { Label } from "@durablehooks/notices/domain/McpMetrics";
import { it } from "@durablehooks/testing/it";
import { Effect } from "effect";
import * as Feedback from "../src/McpFeedback.ts";

const human = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M00001");
const probe = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M00002");
const request = { cookies: {}, headers: {} };
test("enrollment fails closed on opt-out, invalid config, conflicting cohorts or no project", () => {
  const off = () => Effect.void;
  const enabled = Feedback.make(true, human, probe, off);
  expect(enabled(local, request)).toBeUndefined();
  expect(
    enabled(human, { ...request, cookies: { "dh-no-count": "1" } }),
  ).toBeUndefined();
  expect(
    enabled(probe, { ...request, headers: { "sec-gpc": "1" } }),
  ).toBeUndefined();
  expect(
    Feedback.make(false, human, probe, off)(human, request),
  ).toBeUndefined();
  expect(
    Feedback.make(true, human, human, off)(human, request),
  ).toBeUndefined();
  expect(
    Feedback.make(true, human + ",*", probe, off)(human, request),
  ).toBeUndefined();
});

it.effect(
  "synthetic traffic has no reporting tool and only emits fixed aggregate labels",
  () =>
    Effect.gen(function* () {
      const labels: Label[] = [];
      const enabled = Feedback.make(true, human, probe, (label) =>
        Effect.sync(() => {
          labels.push(label);
        }),
      );
      const robot = enabled(probe, request);
      const internal = enabled(human, request);
      if (!robot || !internal)
        return yield* Effect.die("Missing enrolled cohort");
      expect(robot.submit).toBeUndefined();
      yield* robot.read("get_delivery");
      yield* internal.read("get_environment");
      yield* internal.failed(false);
      yield* robot.failed(true);
      expect(labels).toEqual([
        "mcp probe successful reads",
        "mcp probe investigation reads",
        "mcp dogfood successful reads",
        "mcp dogfood failed calls",
        "mcp probe failed calls",
        "mcp probe missing tools",
      ]);
    }),
);

it.effect(
  "reports require explicit consent, reject free text, and only time a diagnosis",
  () =>
    Effect.gen(function* () {
      const labels: Label[] = [];
      const submit = Feedback.make(true, human, "", (label) =>
        Effect.sync(() => {
          labels.push(label);
        }),
      )(human, request)?.submit;
      if (!submit) return yield* Effect.die("Missing outcome tool");
      const input = {
        consent: true,
        outcome: "diagnosed",
        fallback: "both",
        timeToDiagnosis: "1_to_5m",
        missingCapability: true,
      };
      for (const wrong of [
        { consent: false },
        { outcome: "unresolved" },
        { notes: "sensitive" },
        { fallback: "private" },
        { timeToDiagnosis: 42 },
      ])
        expect(yield* submit({ ...input, ...wrong })).toBe(false);
      expect(labels).toEqual([]);
      expect(yield* submit(input)).toBe(true);
      expect(
        yield* submit({
          consent: true,
          outcome: "unresolved",
          fallback: "none",
        }),
      ).toBe(true);
      expect(labels).toEqual([
        "mcp dogfood diagnosed",
        "mcp dogfood diagnosed 1 to 5m",
        "mcp dogfood missing capabilities",
        "mcp dogfood dashboard fallbacks",
        "mcp dogfood api fallbacks",
        "mcp dogfood unresolved",
      ]);
    }),
);
