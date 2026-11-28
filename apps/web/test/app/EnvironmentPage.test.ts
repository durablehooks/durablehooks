/**
 * What frames every screen of an environment, as a person sees it: the
 * count of failed deliveries beside the Deliveries tab, and a banner when
 * an operator has suspended the environment, and none otherwise. It is
 * given the places, addresses and count its queries would have had.
 *
 * The count is of what is failed now, so a failed delivery replayed and
 * delivered leaves it, and the tab agrees with the failed list it leads to.
 */
import { describe } from "bun:test";
import { Addresses } from "@durablehooks/api/Api";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import { Workspace, WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { DateTime, Effect } from "effect";
import { Viewer } from "../../src/app/domain/Viewer.ts";
import { EnvironmentPageNoDeps } from "../../src/app/pages/EnvironmentPage.ts";
import { AppRoute } from "../../src/app/routes.ts";
import { environmentId, now } from "./fixtures.ts";

const workspace = new Workspace({
  id: WorkspaceId.make("wsp_acme"),
  name: "Acme",
});

const environment = (suspendedAt: DateTime.Utc | null) =>
  new Environment({
    id: environmentId,
    workspaceId: workspace.id,
    slug: EnvironmentSlug.make("k3v8q2x9m4ab"),
    name: "production",
    createdAt: DateTime.makeUnsafe("2026-11-20T09:00:00Z"),
    suspendedAt,
  });

/** The page on a stack with sign-in off: one environment, no places. */
const openLocal = () =>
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

/** The page for a person signed in, on an environment of theirs. */
const openSignedIn = (suspendedAt: DateTime.Utc | null) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(EnvironmentPageNoDeps, {
      route: AppRoute.Overview({ params: { environmentId } }),
      viewer: Viewer.SignedIn({
        person: { id: "usr_mara", name: "Mara", email: "mara@example.test" },
      }),
      now,
    });
    s.loaded("addresses", new Addresses({ ingest: "https://in.example.test" }))
      .loaded("places", [
        { workspace, environments: [environment(suspendedAt)] },
      ])
      .loaded("failed", { count: 0, more: false });
    return s;
  });

describe("EnvironmentPage", () => {
  it.effect(
    "the Deliveries tab says how many deliveries are failed now, and nothing when none is",
    () =>
      Effect.gen(function* () {
        const s = yield* openLocal();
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

  it.effect(
    "says, above every screen, that a suspended environment is suspended and what that means",
    () =>
      Effect.gen(function* () {
        const s = yield* openSignedIn(
          DateTime.makeUnsafe("2026-11-27T10:00:00Z"),
        );
        s.expect(Locator.attr("data-slot", "suspended-banner")).toHaveText(
          /This environment is suspended.*not receiving webhooks or sending deliveries.*can still be read.*Contact support/,
        );
        s.expect(HtmlLocator.role("status")).toHaveText(
          /This environment is suspended/,
        );
      }),
  );

  it.effect("says nothing of it on an environment that is not suspended", () =>
    Effect.gen(function* () {
      const s = yield* openSignedIn(null);
      s.expect(Locator.attr("data-slot", "suspended-banner")).toBeAbsent();
      s.expect(Locator.text("suspended")).toBeAbsent();
    }),
  );
});
