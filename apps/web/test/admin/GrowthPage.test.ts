/** Keep sparse populations and unavailable observations visible. */
import { it } from "@durablehooks/testing/it";
import { OperatorGrowth } from "@durablehooks/api/AdminApi";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { Effect } from "effect";
import { GrowthPageNoDeps } from "../../src/admin/pages/growth/GrowthPage.ts";
import { Failure } from "../../src/admin/services/Failure.ts";
import { now } from "./fixtures.ts";

const open = () => HtmlScene.make(GrowthPageNoDeps, {});
const empty = new OperatorGrowth({
  from: now,
  asOf: now,
  newWorkspaces: 0,
  received: 0,
  activated: 0,
  medianHours: null,
  recovered: 0,
  converted: 0,
  activePaid: 0,
  mrrCents: 0,
  exclusionsConfigured: false,
  platformBillable: null,
  day7: { returned: 0, mature: 0 },
  day30: { returned: 0, mature: 0 },
});
it.effect(
  "distinguishes pending retention from a mature zero and shows small samples as counts",
  () =>
    Effect.gen(function* () {
      const page = yield* open();
      page.loaded(
        "growth",
        new OperatorGrowth({
          ...empty,
          newWorkspaces: 3,
          received: 2,
          activated: 1,
          medianHours: 2,
          day7: { returned: 0, mature: 1 },
        }),
      );
      page.expect(Locator.text("Pending", { exact: true })).toHaveCount(1);
      page.expect(Locator.text("0 of 1")).toExist();
      page.expect(Locator.text("2 of 3")).toExist();
      page.expect(Locator.text("2 h")).toExist();
      page.expect(Locator.attr("role", "meter")).toHaveCount(0);
      const mature = yield* open();
      mature.loaded(
        "growth",
        new OperatorGrowth({
          ...empty,
          newWorkspaces: 10,
          received: 6,
          activated: 5,
          medianHours: 1,
          day7: { returned: 2, mature: 5 },
        }),
      );
      mature.expect(Locator.text("6 of 10 · 60%")).toExist();
      mature.expect(Locator.attr("role", "meter")).toHaveCount(3);
    }),
);
it.effect("keeps loading, failure and no signups distinct", () =>
  Effect.gen(function* () {
    const pending = yield* open();
    pending.keepPending("growth");
    pending.expect(Locator.text("Loading…")).toExist();
    const failed = yield* open();
    failed.loadFailed(
      "growth",
      new Failure({ reason: "unreachable", message: "Unavailable" }),
    );
    failed
      .expect(HtmlLocator.role("alert"))
      .toHaveText(/This could not be loaded/);
    const page = yield* open();
    page.loaded("growth", empty);
    page.expect(Locator.text("No new workspaces in this window.")).toExist();
  }),
);
