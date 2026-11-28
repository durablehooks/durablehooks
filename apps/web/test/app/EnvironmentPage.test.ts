/**
 * What frames every screen of an environment, as a person sees it: here,
 * the count of failed deliveries beside the Deliveries tab. It counts what
 * is failed now, so a failed delivery replayed and delivered leaves it,
 * and the tab agrees with the failed list it leads to.
 */
import { describe } from "bun:test";
import { Addresses } from "@durablehooks/api/Api";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Effect } from "effect";
import { Viewer } from "../../src/app/domain/Viewer.ts";
import { EnvironmentPageNoDeps } from "../../src/app/pages/EnvironmentPage.ts";
import { AppRoute } from "../../src/app/routes.ts";
import { environmentId, now } from "./fixtures.ts";

const open = () =>
  Effect.tap(
    HtmlScene.make(EnvironmentPageNoDeps, {
      route: AppRoute.Overview({ params: { environmentId } }),
      viewer: Viewer.Local(),
      now,
    }),
    (s) =>
      Effect.sync(() => {
        s.loaded(
          "addresses",
          new Addresses({ ingest: "https://in.acme.test" }),
        );
      }),
  );

describe("EnvironmentPage", () => {
  it.effect(
    "the Deliveries tab says how many deliveries are failed now, and nothing when none is",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        // Before the count is read, and once it says none: no badge.
        s.expect(HtmlLocator.role("link", { name: "Deliveries" })).toExist();
        s.loaded("failed", { count: 0, more: false });
        s.expect(HtmlLocator.role("link", { name: "Deliveries" })).toExist();

        s.loaded("failed", { count: 3, more: false });
        s.expect(
          HtmlLocator.role("link", { name: "Deliveries 3 failed" }),
        ).toHaveAttribute("href", `/env/${environmentId}/deliveries`);

        // Past the count's cap, it does not claim a number it does not know.
        s.loaded("failed", { count: 100, more: true });
        s.expect(
          HtmlLocator.role("link", { name: "Deliveries 100+ failed" }),
        ).toExist();

        // Replayed and delivered, they are no longer failed.
        s.loaded("failed", { count: 0, more: false });
        s.expect(HtmlLocator.role("link", { name: "Deliveries" })).toExist();
      }),
  );
});
