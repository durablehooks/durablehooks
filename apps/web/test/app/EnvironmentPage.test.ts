/**
 * What every screen of an environment shows above itself: a banner when
 * an operator has suspended the environment, and none otherwise. It is
 * given the places and addresses its queries would have had.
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
import { activity, environmentId, now } from "./fixtures.ts";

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

const open = (suspendedAt: DateTime.Utc | null) =>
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
      .loaded("day", activity());
    return s;
  });

describe("EnvironmentPage", () => {
  it.effect(
    "says, above every screen, that a suspended environment is suspended and what that means",
    () =>
      Effect.gen(function* () {
        const s = yield* open(DateTime.makeUnsafe("2026-11-27T10:00:00Z"));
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
      const s = yield* open(null);
      s.expect(Locator.attr("data-slot", "suspended-banner")).toBeAbsent();
      s.expect(Locator.text("suspended")).toBeAbsent();
    }),
  );
});
