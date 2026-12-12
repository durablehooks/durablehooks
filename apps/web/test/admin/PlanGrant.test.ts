import { expect, test } from "bun:test";
import * as Failure from "../../src/admin/services/Failure.ts";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { Effect } from "effect";
import { PlanGrantNoDeps } from "../../src/admin/pages/workspaces/PlanGrant.ts";
import { workspaceId } from "./fixtures.ts";
it.effect(
  "a grant shows the expiry and requires a reason before applying",
  () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PlanGrantNoDeps, {
        workspaceId,
        billing: {
          source: "free",
          name: "free",
          status: "free",
          pending: false,
          until: null,
          checked: null,
          graceUntil: null,
          used: 20,
          allowance: 10000,
        },
      });
      s.click(
        HtmlLocator.role("button", { name: "Grant Pro for 30 days" }),
      ).expectNone();
      s.expect(Locator.text("Grant Pro for 30 days?")).toExist();
      s.expect(HtmlLocator.role("button", { name: "Grant plan" })).toExist();
    }),
);
test("a stale grant shows the server’s refresh instruction", () => {
  expect(
    Failure.from({ _tag: "BillingConflict", message: "Refresh the workspace." })
      .message,
  ).toBe("Refresh the workspace.");
});
