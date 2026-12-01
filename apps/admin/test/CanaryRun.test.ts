/**
 * What a run of the canary is recorded as in the operator log.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect } from "effect";
import * as CanaryRun from "../src/CanaryRun.ts";

describe("CanaryRun.runTarget", () => {
  it.effect("names a round, or the scenarios asked for once each", () =>
    Effect.sync(() => {
      expect(CanaryRun.runTarget(undefined)).toEqual({
        kind: "canary",
        id: "*",
        label: "Every scenario",
      });
      expect(CanaryRun.runTarget([])).toEqual(CanaryRun.runTarget(undefined));
      expect(CanaryRun.runTarget(["retry"])).toEqual({
        kind: "canary",
        id: "retry",
      });
      expect(CanaryRun.runTarget(["retry", "steady", "retry"]).id).toBe(
        "retry, steady",
      );
      const long = CanaryRun.runTarget(
        Array.from({ length: 40 }, (_, index) => `scenario-${index}`),
      );
      expect(long.id).toHaveLength(128);
      expect(long.id.endsWith("…")).toBe(true);
    }),
  );
});
