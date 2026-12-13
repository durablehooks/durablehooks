import { describe, expect, test } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Router } from "@effect/ui";
import { HtmlCommand } from "@effect/ui/html";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Scene } from "@effect/ui/testing";
import { DateTime, Effect } from "effect";
import { Filter, FilterEvents } from "#ui/filter";
import { BadgeTip } from "#ui/tooltip";
import { partsOf } from "../../src/app/components/CaptureAddress.ts";
import { CopyButton } from "../../src/app/components/CopyButton.ts";
import {
  ColumnsControl,
  ColumnsEvents,
} from "../../src/app/components/Columns.ts";
import type { Freshness } from "../../src/app/domain/WatchRules.ts";
import {
  RequestPage,
  RequestPageEvents,
} from "../../src/app/pages/requests/RequestPage.ts";
import {
  FindRequest,
  listArgs,
  RequestsPageMessage,
  RequestsPageNoDeps,
} from "../../src/app/pages/requests/RequestsPage.ts";
import { AppRoute } from "../../src/app/routes.ts";
import { Failure } from "../../src/app/services/Failure.ts";
import {
  deliveryId,
  environmentId,
  now,
  request,
  requestId,
  routing as makeRouting,
  source,
  sources,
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
    ingest: "https://in.acme.test/in/k3v8q2x9",
    capture: "https://in.acme.test/in/k3v8q2x9",
    environment: "production",
    local: false,
    freshness,
    workspaceId: null,
  }).pipe(
    // What the Source filter offers beyond routing: none, unless a test
    // says otherwise by loading its own.
    Effect.map((s) => {
      s.loaded("seen", sources());
      return s;
    }),
  );

describe("RequestsPage", () => {
  it.effect(
    "Activity offers publication first when only subscribers are configured",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded(
          "routing",
          makeRouting({
            destinations: {
              "acme.main": {
                url: "https://acme.test/events",
                events: ["invoice.paid"],
              },
            },
            connections: [],
          }),
        ).loaded("page", { items: [], next: null });
        s.expect(
          HtmlLocator.role("link", { name: "Publish an event" }),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/requests?origin=outgoing`,
        );
        s.expect(Locator.attr("data-slot", "capture-url")).toExist();
      }),
  );
  it.effect("outgoing starts with subscribers, without receive setup", () =>
    Effect.gen(function* () {
      const s = yield* open({ origin: "outgoing" });
      s.loaded("routing", routing).loaded("page", { items: [], next: null });
      s.expect(Locator.text("No outgoing events yet")).toExist();
      s.expect(
        HtmlLocator.role("link", { name: "Deliveries" }),
      ).toHaveAttribute(
        "href",
        `/env/${environmentId}/deliveries?direction=outgoing`,
      );
      s.expect(Locator.attr("data-slot", "setup-forwarding")).toBeAbsent();
      s.expect(Locator.attr("data-slot", "capture-url")).toBeAbsent();
      s.expect(
        HtmlLocator.role("heading", { name: "Outgoing events" }),
      ).toExist();
    }),
  );
  it.effect("outgoing events show the recipient and no-match outcome", () =>
    Effect.gen(function* () {
      const s = yield* open({ origin: "outgoing" });
      s.loaded("routing", routing).loaded("page", {
        items: [
          request(1, {
            source: "@acme",
            path: "/@acme",
            eventType: "invoice.paid",
            deliveries: { pending: 0, failed: 0, delivered: 0 },
          }),
        ],
        next: null,
      });
      expect(chip(s, "origin")?.value).toBe("outgoing");
      expect(chip(s, "source")?.choices).toContainEqual({
        label: "To acme",
        value: "@acme",
      });
      s.expect(Locator.text("No subscribers")).toExist();
      s.expect(Locator.attr("data-slot", "row-meta")).toHaveText(
        /Outgoing to acme/,
      );
    }),
  );
  it.effect(
    "changing activity views keeps the time and trace but drops request-only filters",
    () =>
      Effect.gen(function* () {
        const s = yield* open({
          source: "stripe",
          request: requestId(2),
          since: "1h",
          q: "invoice",
          before: requestId(8),
        });
        s.loaded("routing", routing).loaded("page", {
          items: [request(2)],
          next: null,
        });
        s.expect(
          HtmlLocator.role("link", { name: "Deliveries" }),
        ).toHaveAttribute(
          "href",
          `/env/${environmentId}/deliveries?since=1h&request=${requestId(2)}`,
        );
      }),
  );

  it.effect(
    "has a chip for each filter, each with the choice the address holds and its default",
    () =>
      Effect.gen(function* () {
        const s = yield* open({ verification: "failed", since: "24h" });
        s.loaded("routing", routing).loaded("page", { items: [], next: null });

        s.expect(HtmlLocator.role("group", { name: "Filters" })).toExist();
        expect(chipLabels(s)).toEqual([
          "Origin",
          "Source",
          "Verification",
          "Outcome",
          "Time",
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

  it.effect(
    "offers each source seen, captured ones too, as Source's choices, and says No deliveries for none",
    () =>
      Effect.gen(function* () {
        const s = yield* open({ source: "old-hook" });
        s.loaded(
          "routing",
          makeRouting({
            destinations: { app: { url: "https://app.acme.test/hooks" } },
            connections: [{ source: "github", destination: "app" }],
            sources: { stripe: { verify: "stripe" } },
          }),
        )
          // Seen in the last day, routed nowhere.
          .loaded("seen", sources(source("inbox")))
          .loaded("page", {
            items: [
              // A capture on screen under a path routing never named.
              request(1, { path: "/inbox-2/receipts", source: "inbox-2" }),
              request(2, { path: "/", source: null }),
            ],
            next: null,
          });
        expect(chip(s, "source")?.choices.map((each) => each.value)).toEqual([
          "",
          "github",
          "inbox",
          "inbox-2",
          // The address's, kept so the chip can say it and clear it.
          "old-hook",
          "stripe",
        ]);
        // `none` holds held requests as well as captured ones: it says
        // what it asks, not "Captured".
        expect(chip(s, "deliveries")?.choices).toContainEqual({
          value: "none",
          label: "No deliveries",
        });
        expect(
          chip(s, "deliveries")?.choices.map((each) => each.label),
        ).not.toContain("Captured");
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

  it.effect(
    "a waiting retry shows its destination and last response while an unattempted delivery stays pending",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        const first = {
          destination: "billing",
          status: "pending",
          readyAt: DateTime.addDuration(now, "30 seconds"),
          attemptCount: 0,
          lastOutcome: null,
          lastDurationMillis: null,
          responseStatus: null,
        } as const;
        const deliveries = { pending: 1, delivered: 0, failed: 0 };
        s.loaded("routing", routing).loaded("page", {
          items: [
            request(1, { deliveries, singleDelivery: first }),
            request(2, {
              deliveries,
              singleDelivery: {
                ...first,
                attemptCount: 1,
                lastOutcome: "Responded",
                responseStatus: 503,
                lastDurationMillis: 23,
              },
            }),
          ],
          next: null,
        });
        s.expect(Locator.text("Retrying", { exact: false })).toExist();
        s.expect(Locator.text("Pending", { exact: true })).toExist();
        s.expect(Locator.text("billing")).toExist();
        s.expect(Locator.text("503")).toExist();
        s.expect(Locator.text("23 ms")).toExist();
      }),
  );
  it.effect("lists each request with where its deliveries stand", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.expect(Locator.text("Loading…")).toExist();
      s.expect(Locator.attr("data-slot", "skeleton-row")).toExist();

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
          // Its one delivery cancelled by hand: routed, not "Captured".
          request(4, {
            path: "/github",
            source: "github",
            deliveries: { pending: 0, delivered: 0, failed: 0, cancelled: 1 },
          }),
        ],
        next: null,
      });

      s.expect(Locator.attr("data-slot", "skeleton-row")).toBeAbsent();
      s.expect(HtmlLocator.role("row")).toHaveCount(5);
      // A row's status and time are drawn twice, once for each layout
      // (stacked under its name when the list is narrow, in columns when
      // wide), and CSS shows one: each is read here in the narrow one.
      const meta = (text: string) =>
        Locator.inside(
          Locator.attr("data-slot", "row-meta"),
          Locator.text(text),
        );
      s.expect(meta("2 of 2 delivered")).toExist();
      // One delivery is its state alone: "1 of 1" says nothing more.
      s.expect(meta("Failed")).toExist();
      s.expect(meta("Cancelled")).toExist();
      s.expect(Locator.text("1 of 1 failed")).toBeAbsent();
      // Sent nowhere: captured, and why behind it.
      s.expect(meta("Captured")).toHaveCount(1);
      s.expect(Locator.text("Captured")).toHaveCount(2);
      s.expect(
        Locator.inside(
          Locator.attr("data-slot", "row-meta"),
          Locator.attr("data-slot", "captured"),
        ),
      ).toHaveAttribute("title", "No handler: kept here, sent nowhere");
      s.expect(HtmlLocator.role("columnheader", { name: "Status" })).toExist();
      s.expect(
        Locator.inside(
          Locator.attr("data-slot", "row-received"),
          Locator.text("41s ago"),
        ),
      ).toHaveCount(4);
      // Its size and identifier are its own page's, not a column's.
      s.expect(Locator.text("1.2 KB")).toBeAbsent();
      s.expect(
        HtmlLocator.role("columnheader", { name: "Identifier" }),
      ).toBeAbsent();
      s.expect(
        HtmlLocator.role("link", { name: "POST /clerk?event=user.created" }),
      ).toHaveAttribute(
        "href",
        // The list with the request open beside it.
        `/env/${environmentId}/requests?request=${requestId(2)}`,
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

  it.effect(
    "says why a list is empty: with none ever, the capture URL's curl and the way to a provider, and nothing to narrow",
    () =>
      Effect.gen(function* () {
        const fresh = yield* open();
        fresh.keepPending("page").keepPending("routing");
        fresh
          .expect(Locator.attr("data-slot", "connect-provider"))
          .toBeAbsent();
        fresh
          .expect(Locator.attr("data-slot", "setup-forwarding"))
          .toBeAbsent();
        fresh
          .loaded("routing", makeRouting({ destinations: {}, connections: [] }))
          .loaded("page", { items: [], next: null });
        // An invitation to send, and what becomes of what is sent, said
        // on the screen, not behind a tooltip.
        fresh.expect(Locator.text("Send a webhook to this URL")).toExist();
        fresh
          .expect(
            Locator.text(
              "Requests appear here. Nothing is forwarded until you choose a handler.",
            ),
          )
          .toExist();
        // The URL is said once: in the list's place, not in the head too.
        fresh.expect(Locator.attr("data-slot", "capture-url")).toHaveCount(1);
        fresh
          .expect(
            Locator.inside(
              Locator.attr("data-slot", "first-webhook"),
              Locator.attr("data-slot", "capture-url"),
            ),
          )
          .toHaveText("https://in.acme.test/in/k3v8q2x9/inbox");
        fresh
          .expect(Locator.attr("data-slot", "first-webhook"))
          .toHaveText(
            /curl -X POST 'https:\/\/in\.acme\.test\/in\/k3v8q2x9\/inbox'/,
          );
        fresh
          .expect(HtmlLocator.role("link", { name: "Guided setup" }))
          .toHaveAttribute("href", `/env/${environmentId}/setup?way=provider`);
        fresh
          .expect(HtmlLocator.role("link", { name: "Set up forwarding" }))
          .toHaveAttribute(
            "href",
            `/env/${environmentId}/setup?provider=other`,
          );
        fresh
          .expect(HtmlLocator.role("link", { name: "Deliveries" }))
          .toHaveAttribute("href", `/env/${environmentId}/deliveries`);
        fresh
          .expect(HtmlLocator.role("link", { name: "Events" }))
          .toHaveAttribute("aria-current", "page");
        fresh
          .expect(Locator.attr("data-slot", "cli"))
          .toHaveText(/dh inbox -e /);
        // Nothing to narrow, and one search on the page: none.
        fresh
          .expect(HtmlLocator.role("group", { name: "Filters" }))
          .toBeAbsent();
        fresh.expect(HtmlLocator.role("searchbox")).toBeAbsent();

        for (const origin of ["sender", "test"] as const) {
          const filtered = yield* open({ origin });
          filtered
            .loaded("routing", routing)
            .loaded("page", { items: [], next: null });
          filtered.expect(Locator.text("No webhooks match")).toExist();
          filtered
            .expect(HtmlLocator.role("group", { name: "Filters" }))
            .toExist();
        }
        const narrowed = yield* open({ deliveries: "failed" });
        narrowed
          .loaded("routing", routing)
          .loaded("page", { items: [], next: null });
        narrowed.expect(Locator.text("No webhooks match")).toExist();
        narrowed
          .expect(Locator.text("Send a webhook to this URL"))
          .toBeAbsent();
        narrowed
          .expect(HtmlLocator.role("group", { name: "Filters" }))
          .toExist();
      }),
  );

  it.effect(
    "offers a capture URL routing gives no handler or check, and none it cannot vouch for",
    () =>
      Effect.gen(function* () {
        // `inbox` is connected to a handler here: never offered.
        const s = yield* open();
        s.loaded(
          "routing",
          makeRouting({
            destinations: { billing: { url: "https://api.acme.test/hooks" } },
            connections: [{ source: "inbox", destination: "billing" }],
          }),
        ).loaded("page", { items: [request(1)], next: null });
        s.expect(Locator.attr("data-slot", "capture-url")).toHaveText(
          "https://in.acme.test/in/k3v8q2x9/inbox-2",
        );
        const [badge] = Scene.children(s.view, BadgeTip);
        expect(badge?.props).toMatchObject({
          text: "Capture only",
          tip: expect.stringMatching(/Not forwarded to a handler or verified/),
        });
        expect(
          Scene.children(s.view, CopyButton).map((button) => button.props),
        ).toContainEqual({
          text: "https://in.acme.test/in/k3v8q2x9/inbox-2",
          label: "Copy the capture URL",
        });

        // Routing that could not be read: no URL, and a word saying so.
        const failed = yield* open();
        failed
          .loadFailed(
            "routing",
            new Failure({
              reason: "unreachable",
              message: "Nothing answered.",
            }),
          )
          .loaded("page", { items: [], next: null });
        failed.expect(Locator.attr("data-slot", "capture-url")).toBeAbsent();
        failed
          .expect(Locator.attr("data-slot", "capture-unavailable"))
          .toExist();
        failed.expect(Locator.text("curl -X POST")).toBeAbsent();

        // Where ingest is was not said: no URL either, however routing reads.
        const unknown = yield* HtmlScene.make(RequestsPageNoDeps, {
          route: route(),
          now,
          ingest: "/in/k3v8q2x9",
          capture: null,
          environment: "production",
          local: false,
          freshness: "live",
          workspaceId: null,
        });
        unknown
          .loaded("seen", sources())
          .loaded("routing", routing)
          .loaded("page", { items: [], next: null });
        unknown.expect(Locator.attr("data-slot", "capture-url")).toBeAbsent();
        unknown.expect(Locator.text("curl -X POST")).toBeAbsent();
      }),
  );

  it.effect(
    "keeps a row's name, marks, status and time whole in a narrow list, with its columns under its name",
    () =>
      Effect.gen(function* () {
        const s = yield* open({ columns: "type,action,pull_request.number" });
        s.loaded("routing", routing).loaded("page", {
          items: [
            request(1, {
              path: "/hooks",
              eventType: "pull_request",
              test: true,
              deliveries: { pending: 0, delivered: 1, failed: 0 },
              fields: {
                type: null,
                action: '"opened"',
                "pull_request.number": "135",
              },
            }),
          ],
          next: null,
        });
        // Narrow (a phone, or a request open beside the list), the first
        // cell holds the row: the other cells and their heads are hidden,
        // and the stacked copy shows instead, so a reader meets each once.
        for (const name of ["action", "Status", "Time"]) {
          s.expect(HtmlLocator.role("columnheader", { name })).toHaveAttribute(
            "class",
            /@max-2xl:hidden/,
          );
        }
        for (const slot of ["row-meta", "row-received", "row-columns"]) {
          s.expect(Locator.attr("data-slot", slot)).toHaveAttribute(
            "class",
            /@2xl:hidden/,
          );
        }
        // Its name and Test mark on the first line, with the time; its
        // method and path, and its status, on the next.
        s.expect(HtmlLocator.role("link", { name: /^pull_request/ })).toExist();
        s.expect(Locator.attr("data-slot", "test-event")).toExist();
        s.expect(Locator.attr("data-slot", "row-received")).toHaveText(
          "41s ago",
        );
        s.expect(Locator.attr("data-slot", "row-meta")).toHaveText(
          /^POST \/hooks.*Delivered$/,
        );
        // Every chosen field, a term and its value, none cut away for
        // another: they wrap.
        const fields = (role: "term" | "definition") =>
          Locator.inside(
            Locator.attr("data-slot", "row-columns"),
            HtmlLocator.role(role),
          );
        s.expect(fields("term")).toHaveCount(3);
        s.expect(
          Locator.inside(
            Locator.attr("data-slot", "row-columns"),
            Locator.text("135"),
          ),
        ).toExist();
        s.expect(
          Locator.inside(
            Locator.attr("data-slot", "row-columns"),
            Locator.text("opened"),
          ),
        ).toExist();
        s.expect(Locator.attr("data-slot", "row-columns")).toHaveAttribute(
          "class",
          /flex-wrap/,
        );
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

  it.effect(
    "names a request by its event type, its method and path beside it, and else by them",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("routing", routing).loaded("page", {
          items: [
            request(1, { eventType: "invoice.paid" }),
            request(2, { path: "/github" }),
          ],
          next: null,
        });

        s.expect(Locator.attr("data-slot", "event-type")).toHaveText(
          "invoice.paid",
        );
        s.expect(Locator.text("POST /stripe")).toExist();
        s.expect(HtmlLocator.role("link", { name: "POST /github" })).toExist();
      }),
  );

  it.effect(
    "shows each path the address names as a column: a string unquoted, null apart from a dash where a body has nothing",
    () =>
      Effect.gen(function* () {
        // A path the API would refuse, in an address someone edited, is
        // passed over.
        const search = {
          columns: "data.object.amount,$.bad,data.object.customer,data.object",
        };
        const s = yield* open(search);
        s.loaded("routing", routing).loaded("page", {
          items: [
            request(1, {
              fields: {
                "data.object.amount": "1200",
                "data.object.customer": '"cus_Qe81"',
                "data.object": '{"id":"in_1"}',
              },
            }),
            request(2, {
              fields: {
                "data.object.amount": null,
                "data.object.customer": "null",
                "data.object": null,
              },
            }),
          ],
          next: null,
        });

        s.expect(
          HtmlLocator.role("columnheader", { name: "data.object.amount" }),
        ).toExist();
        s.expect(
          HtmlLocator.role("columnheader", { name: "data.object.customer" }),
        ).toExist();
        s.expect(HtmlLocator.role("columnheader")).toHaveCount(6);
        s.expect(Locator.text("1200")).toExist();
        // A string is its text: the API's JSON quotes are not shown.
        s.expect(Locator.text("cus_Qe81")).toExist();
        s.expect(Locator.text('"cus_Qe81"')).toBeAbsent();
        s.expect(Locator.attr("title", "cus_Qe81")).toExist();
        // An object is its JSON.
        s.expect(Locator.text('{"id":"in_1"}')).toExist();
        // JSON's null is said, apart from the dash of nothing at a path.
        // Once in its column, and once in the fields under the name that a
        // narrow list shows in the columns' place.
        s.expect(Locator.text("null")).toHaveCount(2);
        s.expect(Locator.text("—")).toHaveCount(4);
        s.expect(Locator.attr("title", "Nothing at data.object")).toExist();
        // The list reads them, as the address names them once read.
        expect(listArgs(route(search)).columns).toBe(
          "data.object.amount,data.object.customer,data.object",
        );
      }),
  );

  it.effect("Columns puts the columns chosen in the address", () =>
    Effect.gen(function* () {
      const s = yield* open({ columns: "type", before: requestId(9) });
      s.loaded("routing", routing).loaded("page", { items: [], next: null });

      s.childEmit(
        ColumnsControl,
        "columns",
        ColumnsEvents.Chose({ columns: ["type", "data.object.amount"] }),
      ).expectExact(Router.PatchSearch);
      // The same rows, shown differently: the page stays where it is.
      expect(s.pending[0]?.command.args).toMatchObject({
        patch: { columns: "type,data.object.amount" },
        history: "push",
      });
      expect(s.pending[0]?.command.args).not.toHaveProperty("patch.before");
      s.resolve(Router.PatchSearch, "navigated");

      s.childEmit(
        ColumnsControl,
        "columns",
        ColumnsEvents.Chose({ columns: [] }),
      ).expectExact(Router.PatchSearch);
      expect(s.pending[0]?.command.args).toMatchObject({
        patch: { columns: undefined },
      });
      s.resolve(Router.PatchSearch, "navigated");
    }),
  );

  describe("searching bodies and headers", () => {
    it.effect(
      "the search field is the address's q, and a new search starts the list again",
      () =>
        Effect.gen(function* () {
          const s = yield* open({ before: requestId(9), source: "stripe" });
          s.loaded("routing", routing).loaded("page", {
            items: [],
            next: null,
          });
          s.fire(Locator.attr("data-slot", "search-form"), "submit", {
            entries: [["q", "  type:invoice.paid "]],
          }).expectExact(Router.PatchSearch);
          expect(s.pending[0]?.command.args).toMatchObject({
            patch: { q: "type:invoice.paid", before: undefined },
            history: "push",
          });
          s.resolve(Router.PatchSearch, "navigated");

          const searched = yield* open({ q: "acme", source: "stripe" });
          searched.loaded("routing", routing).loaded("page", {
            items: [request(1)],
            next: null,
            searched: { rows: 3, until: null },
          });
          searched
            .expect(
              HtmlLocator.role("searchbox", {
                name: "Search webhooks, bodies and headers",
              }),
            )
            .toHaveAttribute("value", "acme");
          searched
            .expect(HtmlLocator.role("link", { name: "Clear the search" }))
            .toHaveAttribute(
              "href",
              `/env/${environmentId}/requests?source=stripe`,
            );
          // The list reads it, as the address has it.
          expect(listArgs(route({ q: "acme" }))).toMatchObject({ q: "acme" });
          // It searched to the oldest: nothing more to say.
          searched.expect(Locator.attr("data-slot", "searched")).toBeAbsent();
        }),
    );

    it.effect(
      "is the page's one search: ⌘K focuses it, and an identifier opens its request beside the list",
      () =>
        Effect.gen(function* () {
          const s = yield* open({ source: "stripe" });
          s.loaded("routing", routing).loaded("page", {
            items: [request(1)],
            next: null,
          });
          s.expect(HtmlLocator.role("searchbox")).toHaveAttribute(
            "aria-keyshortcuts",
            "Meta+K Control+K",
          );
          // From anywhere, a field included, with either key.
          s.fireDocument("keydown", { key: "k", meta: true, editable: true })
            .expectDefaultPrevented()
            .expectExact(HtmlCommand.Focus);
          expect(s.pending[0]?.command.args).toMatchObject({
            ref: { key: "RequestsSearch" },
          });
          s.resolve(HtmlCommand.Focus, { found: true });
          s.fireDocument("keydown", { key: "k", ctrl: true }).expectExact(
            HtmlCommand.Focus,
          );
          s.resolve(HtmlCommand.Focus, { found: true });

          // A delivery's identifier: its request, found, opens beside the
          // list as a step of history, keeping what narrows it.
          s.fire(Locator.attr("data-slot", "search-form"), "submit", {
            entries: [["q", ` ${deliveryId(3)} `]],
          }).expectExact(FindRequest);
          expect(s.pending[0]?.command.args).toEqual({
            environmentId,
            id: deliveryId(3),
          });
          s.resolve(
            FindRequest,
            RequestsPageMessage.SucceededFind({ requestId: requestId(3) }),
          );
          // And focus leaves the field, so Esc closes it again: for the
          // list, as its row is on another page.
          expect(s.pending.map((each) => each.command.name)).toEqual([
            "@effect/ui/Router/PatchSearch",
            HtmlCommand.Focus.name,
          ]);
          expect(s.pending[0]?.command.args).toMatchObject({
            patch: { request: requestId(3) },
            history: "push",
          });
          expect(s.pending[1]?.command.args).toMatchObject({
            ref: { key: "RequestsList" },
          });
          s.resolve(Router.PatchSearch, "navigated");
          s.resolve(HtmlCommand.Focus, { found: true });

          // One on the page: for its row, where J and K go on from.
          s.fire(Locator.attr("data-slot", "search-form"), "submit", {
            entries: [["q", requestId(1)]],
          }).expectExact(FindRequest);
          s.resolve(
            FindRequest,
            RequestsPageMessage.SucceededFind({ requestId: requestId(1) }),
          );
          expect(s.pending[1]?.command.args).toMatchObject({
            ref: { key: `RequestRow[${requestId(1)}]` },
          });
          s.resolve(Router.PatchSearch, "navigated");
          s.resolve(HtmlCommand.Focus, { found: true });

          // One that names nothing says so, under the bar.
          s.fire(Locator.attr("data-slot", "search-form"), "submit", {
            entries: [["q", requestId(8)]],
          }).expectExact(FindRequest);
          s.resolve(
            FindRequest,
            RequestsPageMessage.FailedFind({
              message: "No request with that identifier in this environment.",
            }),
          );
          s.expect(Locator.attr("data-slot", "search-error")).toHaveText(
            "No request with that identifier in this environment.",
          );
        }),
    );

    it.effect("says the terms back as the API will read them", () =>
      Effect.gen(function* () {
        const s = yield* open({
          q: 'type:invoice.paid "card declined" header.X-Event:push',
        });
        s.loaded("routing", routing).loaded("page", { items: [], next: null });

        s.expect(Locator.attr("data-slot", "search-terms")).toHaveText(
          'Every one of type is invoice.paid"card declined"header x-event contains push',
        );
        s.expect(Locator.text("No webhooks match")).toExist();
      }),
    );

    it.effect("says why the API could not read a search, beside it", () =>
      Effect.gen(function* () {
        const s = yield* open({ q: "a..b:1" });
        s.loaded("routing", routing).loadFailed(
          "page",
          new Failure({
            reason: "refused",
            message: `"a..b" is not a field's path: use dotted keys`,
          }),
        );

        s.expect(Locator.attr("data-slot", "search-error"))
          .toHaveAttribute("role", "alert")
          .expect(Locator.attr("data-slot", "search-error"))
          .toHaveText(`"a..b" is not a field's path: use dotted keys`);
        s.expect(Locator.text("Nothing was searched")).toExist();
        s.expect(Locator.attr("data-slot", "search-terms")).toBeAbsent();
      }),
    );

    it.effect(
      "a search that stopped short says how far, and Search older goes on from there",
      () =>
        Effect.gen(function* () {
          const empty = yield* open({ q: "acme" });
          empty.loaded("routing", routing).loaded("page", {
            items: [],
            next: requestId(9),
            searched: { rows: 2000, until: requestId(9) },
          });
          empty
            .expect(Locator.text("No match in the newest 2,000 requests"))
            .toExist();
          empty
            .expect(HtmlLocator.role("link", { name: "Search older" }))
            .toHaveAttribute(
              "href",
              `/env/${environmentId}/requests?before=${requestId(9)}&q=acme`,
            );

          const some = yield* open({ q: "acme", before: requestId(20) });
          some.loaded("routing", routing).loaded("page", {
            items: [request(12)],
            next: requestId(9),
            searched: { rows: 2000, until: requestId(9) },
          });
          some
            .expect(Locator.attr("data-slot", "searched"))
            .toHaveText("Searched 2,000 more requests");
          some
            .expect(HtmlLocator.role("link", { name: "Search older" }))
            .toHaveAttribute(
              "href",
              `/env/${environmentId}/requests?before=${requestId(9)}&q=acme`,
            );
          // Said once: the pager's Older is the same step, renamed.
          some.expect(HtmlLocator.role("link", { name: "Older" })).toBeAbsent();
          some.expect(Locator.text("Older")).toBeAbsent();

          // A full page of matches pages as any list does.
          const full = yield* open({ q: "acme" });
          full.loaded("routing", routing).loaded("page", {
            items: [request(1)],
            next: requestId(1),
            searched: { rows: 40, until: requestId(1) },
          });
          full.expect(Locator.attr("data-slot", "searched")).toBeAbsent();
          full
            .expect(HtmlLocator.role("link", { name: "Older" }))
            .toHaveAttribute(
              "href",
              `/env/${environmentId}/requests?before=${requestId(1)}&q=acme`,
            );
        }),
    );
  });

  describe("a request beside the list", () => {
    const rows = { items: [request(1), request(2), request(3)], next: null };
    const link = (n: number) => Locator.attr("data-request", requestId(n));
    const panel = HtmlLocator.role("complementary", { name: "The request" });
    /** The commands the last step asked for, by name, in order. */
    const asked = (s: {
      readonly pending: ReadonlyArray<{
        readonly command: { readonly name: string };
      }>;
    }) => s.pending.map((each) => each.command.name);

    it.effect(
      "a row's click opens its request beside the list, in a new step of history, and its address does the same from a new tab",
      () =>
        Effect.gen(function* () {
          const s = yield* open({ source: "stripe" });
          s.loaded("routing", routing).loaded("page", rows);
          s.expect(panel).toBeAbsent();
          s.expect(link(2)).toHaveAttribute(
            "href",
            `/env/${environmentId}/requests?source=stripe&request=${requestId(2)}`,
          );

          s.click(link(2)).expectExact(Router.PatchSearch);
          expect(s.pending[0]?.command.args).toMatchObject({
            patch: { request: requestId(2) },
            history: "push",
          });
          s.resolve(Router.PatchSearch, "navigated");

          // A click the browser takes for a new tab is left to it.
          s.fire(link(2), "click", {
            button: 0,
            meta: true,
            ctrl: false,
            shift: false,
            alt: false,
          }).expectIgnored();
        }),
    );

    it.effect(
      "another row's click, with a request open, moves the panel in the same step of history, so Back closes it",
      () =>
        Effect.gen(function* () {
          const s = yield* open({ request: requestId(2) });
          s.loaded("routing", routing).loaded("page", rows);
          s.click(link(3)).expectExact(Router.PatchSearch);
          expect(s.pending[0]?.command.args).toMatchObject({
            patch: { request: requestId(3) },
            history: "replace",
          });
          s.resolve(Router.PatchSearch, "navigated");
        }),
    );

    it.effect(
      "the open request is drawn beside the list, and its row marked",
      () =>
        Effect.gen(function* () {
          const s = yield* open({ request: requestId(2) });
          s.loaded("routing", routing).loaded("page", rows);

          s.expect(panel).toExist();
          s.expect(link(2)).toHaveAttribute("aria-current", "true");
          s.expect(Locator.attr("aria-current", "true")).toHaveCount(1);
          // Its read is the list's without the request open.
          expect(
            s.current.queryInfo().find((query) => query.name === "page")?.args,
          ).toEqual(listArgs(route()));
          // Paging keeps it open.
          s.expect(link(1)).toHaveAttribute(
            "href",
            `/env/${environmentId}/requests?request=${requestId(1)}`,
          );
        }),
    );

    it.effect("the list's own read leaves out the request open beside it", () =>
      Effect.sync(() => {
        expect(
          listArgs(route({ source: "stripe", request: requestId(2) })),
        ).toEqual(listArgs(route({ source: "stripe" })));
        expect(listArgs(route({ request: requestId(2) }))).not.toHaveProperty(
          "request",
        );
      }),
    );

    it.effect(
      "J and K move the focus down and up the rows, and with a request open the panel moves too, in the same step of history",
      () =>
        Effect.gen(function* () {
          const closed = yield* open();
          closed.loaded("routing", routing).loaded("page", rows);
          // Nothing listens for a letter until focus is in the list or
          // the panel, and nothing after it leaves.
          closed.fireDocument("keydown", { key: "j" }).expectIgnored();
          closed.fire(Locator.tag("table"), "focusin", { within: false });
          closed.fire(Locator.tag("table"), "focusout", { within: false });
          closed.fireDocument("keydown", { key: "j" }).expectIgnored();
          closed.fire(Locator.tag("table"), "focusin", { within: false });
          // From nothing, the first row; the address is left alone.
          closed.fireDocument("keydown", { key: "j" }).expectDefaultPrevented();
          expect(asked(closed)).toEqual([HtmlCommand.Focus.name]);
          expect(closed.pending[0]?.command.args).toMatchObject({
            ref: { key: `RequestRow[${requestId(1)}]` },
          });
          closed.resolve(HtmlCommand.Focus, { found: true });
          const focused = () => closed.pending[0]?.command.args;
          closed.fireDocument("keydown", { key: "j" });
          expect(focused()).toMatchObject({
            ref: { key: `RequestRow[${requestId(2)}]` },
          });
          closed.resolve(HtmlCommand.Focus, { found: true });
          closed.fireDocument("keydown", { key: "k" });
          expect(focused()).toMatchObject({
            ref: { key: `RequestRow[${requestId(1)}]` },
          });
          closed.resolve(HtmlCommand.Focus, { found: true });
          // Typing in a field is typing.
          closed
            .fireDocument("keydown", { key: "j", editable: true })
            .expectIgnored();

          const opened = yield* open({ request: requestId(2) });
          opened.loaded("routing", routing).loaded("page", rows);
          opened.fire(Locator.tag("table"), "focusin", { within: false });
          opened.fireDocument("keydown", { key: "j" });
          expect(asked(opened)).toEqual([
            HtmlCommand.Focus.name,
            "@effect/ui/Router/PatchSearch",
          ]);
          expect(opened.pending[1]?.command.args).toMatchObject({
            patch: { request: requestId(3) },
            history: "replace",
          });
          opened.resolve(HtmlCommand.Focus, { found: true });
          opened.resolve(Router.PatchSearch, "navigated");
        }),
    );

    it.effect(
      "Esc and the panel's close close it, back on its row; with nothing open Esc is left alone",
      () =>
        Effect.gen(function* () {
          const s = yield* open({ request: requestId(2) });
          s.loaded("routing", routing).loaded("page", rows);
          s.fire(Locator.tag("table"), "focusin", { within: false });
          s.fireDocument("keydown", { key: "Escape" });
          expect(asked(s)).toEqual([
            "@effect/ui/Router/PatchSearch",
            HtmlCommand.Focus.name,
          ]);
          expect(s.pending[0]?.command.args).toMatchObject({
            patch: { request: undefined },
            history: "push",
          });
          expect(s.pending[1]?.command.args).toMatchObject({
            ref: { key: `RequestRow[${requestId(2)}]` },
          });
          s.resolve(Router.PatchSearch, "navigated");
          s.resolve(HtmlCommand.Focus, { found: true });

          s.childEmit(RequestPage, requestId(2), RequestPageEvents.Closed());
          expect(asked(s)).toEqual([
            "@effect/ui/Router/PatchSearch",
            HtmlCommand.Focus.name,
          ]);
          s.resolve(Router.PatchSearch, "navigated");
          s.resolve(HtmlCommand.Focus, { found: true });

          const none = yield* open();
          none.loaded("routing", routing).loaded("page", rows);
          none.fire(Locator.tag("table"), "focusin", { within: false });
          none.fireDocument("keydown", { key: "Escape" }).expectIgnored();
        }),
    );

    it.effect(
      "Esc closes it with focus on nothing, as on a phone whose list is hidden under it, and is a field's own in a field",
      () =>
        Effect.gen(function* () {
          // No focus came into the list: the row clicked was hidden by the
          // request it opened, and focus fell to the page.
          const s = yield* open({ request: requestId(2) });
          s.loaded("routing", routing).loaded("page", rows);
          s.fireDocument("keydown", { key: "Escape" });
          expect(asked(s)).toEqual([
            "@effect/ui/Router/PatchSearch",
            HtmlCommand.Focus.name,
          ]);
          s.resolve(Router.PatchSearch, "navigated");
          s.resolve(HtmlCommand.Focus, { found: true });

          // In a field, Esc is the field's (a search field clears), and
          // J and K are typing.
          const typing = yield* open({ request: requestId(2) });
          typing.loaded("routing", routing).loaded("page", rows);
          typing
            .fireDocument("keydown", { key: "Escape", editable: true })
            .expectIgnored();
          typing.fireDocument("keydown", { key: "j" }).expectIgnored();
        }),
    );

    it.effect(
      "closed on a page its row is not on, focus goes back to the list, never to nothing",
      () =>
        Effect.gen(function* () {
          const s = yield* open({ request: requestId(9) });
          s.loaded("routing", routing).loaded("page", rows);
          s.fire(Locator.tag("table"), "focusin", { within: false });
          s.fireDocument("keydown", { key: "Escape" });
          expect(asked(s)).toEqual([
            "@effect/ui/Router/PatchSearch",
            HtmlCommand.Focus.name,
          ]);
          expect(s.pending[1]?.command.args).toMatchObject({
            ref: { key: "RequestsList" },
          });
          s.expect(Locator.tag("table")).toHaveAttribute("tabindex", "-1");
          s.resolve(Router.PatchSearch, "navigated");
          s.resolve(HtmlCommand.Focus, { found: true });
        }),
    );

    it.effect(
      "a request the panel made (Edit and send) opens in its place, a step of history",
      () =>
        Effect.gen(function* () {
          const s = yield* open({ request: requestId(2) });
          s.loaded("routing", routing).loaded("page", rows);
          s.childEmit(
            RequestPage,
            requestId(2),
            RequestPageEvents.Opened({ requestId: requestId(7) }),
          ).expectExact(Router.PatchSearch);
          expect(s.pending[0]?.command.args).toMatchObject({
            patch: { request: requestId(7) },
            history: "push",
          });
          s.resolve(Router.PatchSearch, "navigated");
        }),
    );
  });
});

describe("the capture URL, too long for its frame", () => {
  test.each([
    [
      "https://in.durablehooks.com/in/k3v8q2x9/inbox-2",
      ["https://in.durablehooks.com/in/", "k3v8q2x9/inbox-2"],
    ],
    [
      "http://localhost:4730/in/local/inbox",
      ["http://localhost:4730/in/", "local/inbox"],
    ],
    // Not in the usual shape: its last segment is kept.
    ["https://hooks.acme.test/inbox", ["https://hooks.acme.test/", "inbox"]],
  ] as const)(
    "%s cuts its origin and keeps the address and source",
    (url, parts) => {
      expect(partsOf(url)).toEqual(parts);
      expect(partsOf(url).join("")).toBe(url);
    },
  );
});
