/** Consent from before search attribution covered feature usage alone. */
import { expect, test } from "bun:test";
import { analyticsChoice } from "../../src/AnalyticsChoice.ts";

test("previous analytics grants require fresh consent but refusals persist", () => {
  const stored = new Map<string, string>();
  const read = (name: string) => stored.get(name) ?? null;
  expect(analyticsChoice(read)).toBeNull();
  stored.set("durablehooks.analytics.v1", "previous-browser");
  expect(analyticsChoice(read)).toBeNull();
  stored.set("durablehooks.analytics.v1", "off");
  expect(analyticsChoice(read)).toBe("off");
  stored.set("durablehooks.analytics.v2", "new-browser");
  expect(analyticsChoice(read)).toBe("new-browser");
  stored.set("durablehooks.analytics.v2", "off");
  expect(analyticsChoice(read)).toBe("off");
  expect(
    analyticsChoice(() => {
      throw new Error("storage disabled");
    }),
  ).toBe("off");
});
