import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Router } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { Effect } from "effect";
import { Filter, FilterEvents } from "#ui/filter";
import type { Freshness } from "../../src/app/domain/WatchRules.ts";
import { RequestsPageNoDeps } from "../../src/app/pages/requests/RequestsPage.ts";
import { AppRoute } from "../../src/app/routes.ts";
import { Failure } from "../../src/app/services/Failure.ts";
import {
  environmentId,
  now,
  request,
  requestId,
  routing as makeRouting,
} from "./fixtures.ts";
import { chip, chipLabels } from "../ui/chips.ts";

const route = (
  search: Parameters<typeof AppRoute.Requests>[0]["search"] = {},
) => AppRoute.Requests({ params: { environmentId }, search });

const routing = makeRouting();

const open = (
  search?: Parameters<typeof route>[0],
  freshness: Freshness = "live",
) =>
  HtmlScene.make(RequestsPageNoDeps, {
    route: route(search),
    now,
    freshness,
  });

describe("RequestsPage", () => {
  it.effect(
    "has a chip for each filter, each with the choice the address holds and its default",
    () =>
      Effect.gen(function* () {
        const s = yield* open({ verification: "failed", since: "24h" });
        s.loaded("routing", routing).loaded("page", { items: [], next: null });

        s.expect(HtmlLocator.role("group", { name: "Filters" })).toExist();
        expect(chipLabels(s)).toEqual([
          "Source",
          "Verification",
          "Deliveries",
          "Received",
        ]);
        expect(chip(s, "verification")?.value).toBe("failed");
        expect(chip(s, "source")?.value).toBe("");
        // Received narrows nothing at "Any time", the address's default.
        expect(chip(s, "since")).toMatchObject({
          value: "24h",
          defaultValue: "all",
        });
      }),
  );

  it.effect("a chip's × widens the list to every time again", () =>
    Effect.gen(function* () {
      const s = yield* open({ since: "24h" });
      s.loaded("routing", routing).loaded("page", { items: [], next: null });

      // The × reports a pick of the default, which leaves the address.
      s.childEmit(
        Filter,
        "since",
        FilterEvents.Picked({ value: "all" }),
      ).expectExact(Router.PatchSearch);
      expect(s.pending[0]?.command.args).toMatchObject({
        patch: { since: "all", before: undefined },
      });
      s.resolve(Router.PatchSearch, "navigated");
    }),
  );

  it.effect("lists each request with where its deliveries stand", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.expect(Locator.text("Loading…")).toExist();

      s.loaded("routing", routing).loaded("page", {
        items: [
          request(1),
          request(2, {
            path: "/clerk",
            query: "event=user.created",
            source: "clerk",
            deliveries: { pending: 0, delivered: 0, failed: 1 },
          }),
          request(3, {
            path: "/linear",
            source: "linear",
            deliveries: { pending: 0, delivered: 0, failed: 0 },
          }),
        ],
        next: null,
      });

      s.expect(HtmlLocator.role("row")).toHaveCount(4);
      s.expect(Locator.text("2 of 2 delivered")).toExist();
      s.expect(Locator.text("1 of 1 failed")).toExist();
      s.expect(Locator.text("Not routed")).toExist();
      s.expect(Locator.text("41s ago")).toHaveCount(3);
      s.expect(Locator.text("1.2 KB")).toHaveCount(3);
      s.expect(
        HtmlLocator.role("link", { name: "POST/clerk?event=user.created" }),
      ).toHaveAttribute(
        "href",
        `/env/${environmentId}/requests/${requestId(2)}`,
      );
    }),
  );

  it.effect("a new choice starts the list again from its newest page", () =>
    Effect.gen(function* () {
      const s = yield* open({ before: requestId(9) });
      s.loaded("routing", routing).loaded("page", { items: [], next: null });

      // A scene shows this screen's own markup and not a child's, so the
      // filter's pick is given as the filter would have reported it.
      s.childEmit(
        Filter,
        "deliveries",
        FilterEvents.Picked({ value: "failed" }),
      ).expectExact(Router.PatchSearch);
      expect(s.pending[0]?.command.args).toMatchObject({
        patch: { deliveries: "failed" },
      });
      s.resolve(Router.PatchSearch, "navigated");
    }),
  );

  it.effect("pages back from the newest, and comes back to it", () =>
    Effect.gen(function* () {
      const first = yield* open();
      first
        .loaded("routing", routing)
        .loaded("page", { items: [request(1)], next: requestId(1) });

      first
        .expect(HtmlLocator.role("link", { name: "Older" }))
        .toHaveAttribute(
          "href",
          `/env/${environmentId}/requests?before=${requestId(1)}`,
        );
      first.expect(HtmlLocator.role("link", { name: "Newest" })).toBeAbsent();

      const second = yield* open({ before: requestId(1), source: "stripe" });
      second
        .loaded("routing", routing)
        .loaded("page", { items: [request(2)], next: null });

      second
        .expect(HtmlLocator.role("link", { name: "Newest" }))
        .toHaveAttribute(
          "href",
          `/env/${environmentId}/requests?source=stripe`,
        );
      second.expect(HtmlLocator.role("link", { name: "Older" })).toBeAbsent();
    }),
  );

  it.effect("says why a list is empty", () =>
    Effect.gen(function* () {
      const fresh = yield* open();
      fresh
        .loaded("routing", routing)
        .loaded("page", { items: [], next: null });
      fresh.expect(Locator.text("No requests yet")).toExist();

      const narrowed = yield* open({ deliveries: "failed" });
      narrowed
        .loaded("routing", routing)
        .loaded("page", { items: [], next: null });
      narrowed.expect(Locator.text("No requests match")).toExist();
    }),
  );

  it.effect("says so when the list could not be read", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("routing", routing).loadFailed(
        "page",
        new Failure({
          reason: "forbidden",
          message: "You do not have access to this environment.",
        }),
      );

      s.expect(HtmlLocator.role("alert")).toHaveText(
        /You do not have access to this environment\./,
      );
    }),
  );
});
