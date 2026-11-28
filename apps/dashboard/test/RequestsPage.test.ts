import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Router } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { Effect } from "effect";
import { RequestsPageNoDeps } from "../src/pages/requests/RequestsPage.ts";
import { AppRoute } from "../src/routes.ts";
import { Failure } from "../src/services/Failure.ts";
import {
  environmentId,
  now,
  request,
  requestId,
  routing as makeRouting,
} from "./fixtures.ts";

const route = (
  search: Parameters<typeof AppRoute.Requests>[0]["search"] = {},
) => AppRoute.Requests({ params: { environmentId }, search });

const routing = makeRouting();

const open = (search?: Parameters<typeof route>[0]) =>
  HtmlScene.make(RequestsPageNoDeps, { route: route(search), now });

describe("RequestsPage", () => {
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

  it.effect(
    "offers the sources routing names, and the one in the address",
    () =>
      Effect.gen(function* () {
        const s = yield* open({ source: "retired" });
        s.loaded("routing", routing).loaded("page", { items: [], next: null });

        s.expect(
          Locator.inside(HtmlLocator.label("Source"), Locator.tag("option")),
        ).toHaveCount(4);
        s.expect(HtmlLocator.label("Source")).toHaveValue("retired");
      }),
  );

  it.effect("a new choice starts the list again from its newest page", () =>
    Effect.gen(function* () {
      const s = yield* open({ before: requestId(9) });
      s.loaded("routing", routing).loaded("page", { items: [], next: null });

      s.change(HtmlLocator.label("Deliveries"), "failed").expectExact(
        Router.PatchSearch,
      );
      expect(s.pending[0]?.command.args).toMatchObject({
        patch: { deliveries: "failed" },
      });
      s.resolve(Router.PatchSearch, "navigated");
    }),
  );

  it.effect(
    "pages back from the newest, and says when a page is not live",
    () =>
      Effect.gen(function* () {
        const first = yield* open();
        first
          .loaded("routing", routing)
          .loaded("page", { items: [request(1)], next: requestId(1) });

        first.expect(Locator.text("Live")).toExist();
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

        second.expect(Locator.text("Live")).toBeAbsent();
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
