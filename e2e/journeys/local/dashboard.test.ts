/**
 * A developer on their own machine, with sign-in off, opens the dashboard
 * the local stack serves and watches a webhook arrive.
 *
 * The documented promise (docs/definition.md, "Dashboard"): the same app
 * runs against the local stack with sign-in off, on the API contract the
 * CLI uses. CONTRIBUTING.md, "Run it locally", says where: `/app` on the
 * web address `bun run dev` prints. A list is "Live": it shows a new
 * webhook within a few seconds, with no reload.
 *
 * "Live" means pushed (docs/relay.md, section 1, "Watchers"): it says so
 * only while the page holds the environment's socket, and then the lists
 * are not polled, only read again now and then (once a minute) in case
 * something was missed. So a webhook shown within ten seconds of being
 * sent, once the page says "Live", was pushed. The socket is the page's
 * own origin, which its content security policy (`connect-src 'self'`)
 * allows: "Live" is said only once the first frame has come over it.
 *
 * The bar names the machine `dh listen` runs on while it listens, with
 * sign-in off as with it on (docs/relay.md, section 5).
 *
 * It needs Chrome (`support/Chrome.ts`). Without it, it is skipped, unless
 * `DURABLEHOOKS_E2E_REQUIRE_CHROME=1`.
 */
import { expect } from "bun:test";
import { Effect } from "effect";
import { Acme } from "../../support/Acme.ts";
import * as Chrome from "../../support/Chrome.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import * as Http from "../../support/Http.ts";
import { fontOrigins, inChrome } from "../../support/InChrome.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

inChrome(
  "a developer watches a webhook arrive and be delivered, in the local dashboard",
  (chromePath) =>
    Effect.gen(function* () {
      const open = yield* OpenStack;
      const acme = yield* Acme;
      const environment = yield* Names.environment;
      const receiver = yield* Names.receiver("dashboard");
      const dashboard = `${open.webUrl}/app/env/${environment}`;
      const applied = yield* Http.send(
        "PUT",
        `${open.apiUrl}/v1/environments/${environment}/routing`,
        {
          json: {
            destinations: { billing: { url: acme.hook(receiver) } },
            connections: [{ source: "stripe", destination: "billing" }],
          },
        },
      );
      expect(applied.status).toBe(200);

      // Nothing has arrived: the list says so, and that it is live.
      const page = yield* Chrome.launch(chromePath);
      yield* page.navigate(`${dashboard}/requests`);
      yield* page.says("No requests yet");
      yield* page.says("Live");
      // With sign-in off there is no account, and the bar names the
      // stack's environment instead, sign-in off on hover.
      expect(yield* page.shows("[data-slot=stack-environment]")).toBe("local");
      expect(
        yield* page.evaluate(
          `document.querySelector("[data-slot=stack-environment]").title`,
        ),
      ).toBe("Sign-in off");

      // A webhook arrives, and shows without a reload; then its delivery
      // settles, and that shows too.
      const sent = yield* Http.send(
        "POST",
        `${open.ingestUrl}/in/${environment}/stripe/invoices`,
        { json: { type: "invoice.paid", amount: 4900 } },
      );
      expect(sent.status).toBe(200);
      yield* page.says("/stripe/invoices", "20 seconds");
      yield* page.says("1 of 1 delivered", "40 seconds");
      // Its row is named by the type its body says (docs/inspecting).
      expect(yield* page.shows("[data-slot=event-type]")).toBe("invoice.paid");

      // The request itself, beside the list: where it went, and what was
      // sent. Its address is the list's, with the request open.
      yield* page.click("[data-slot=row-link]");
      yield* page.shows("[data-slot=panel]");
      yield* page.says("billing");
      yield* page.says("Delivered");
      expect(yield* page.address).toContain(
        `/app/env/${environment}/requests?request=req_`,
      );
      yield* page.evaluate(
        `[...document.querySelectorAll('[data-slot=panel] [role=tab]')].find((tab) => tab.textContent.trim() === "Body").click()`,
      );
      yield* page.says('"invoice.paid"');
      // Esc closes it, back on its row; Enter opens it again.
      yield* page.press("Escape");
      yield* eventually(
        Effect.flatMap(page.address, (address) =>
          holds("the panel closed", address, (at) => !at.includes("request=")),
        ),
        { what: "Esc to close the request", within: "5 seconds" },
      );
      yield* page.press("Enter");
      yield* page.shows("[data-slot=panel]");
      expect(yield* page.address).toContain("?request=req_");

      // Columns, at the end of the filter bar, adds a path into each body
      // as a column of the list, kept in its address.
      yield* page.navigate(`${dashboard}/requests`);
      yield* page.says("invoice.paid");
      yield* page.click("[data-slot=columns] button");
      yield* page.fill("input[name=path]", "amount");
      yield* page.press("Enter");
      yield* eventually(
        Effect.flatMap(page.address, (address) =>
          holds("the column in the address", address, (at) =>
            at.includes("columns=amount"),
          ),
        ),
        { what: "Columns to add the column", within: "5 seconds" },
      );
      yield* page.says("4900");

      // Save view, at the end of the filter bar, keeps the list as it is
      // narrowed under a name in the sidebar (docs/inspecting, "Saved
      // views"); from another list, its link opens it again, marked. The
      // window is wide enough for the sidebar to be open beside the list.
      yield* page.resize(1280, 900);
      yield* page.click("[data-slot=save-view] button");
      yield* page.fill("input[name=name]", "Invoice amounts");
      yield* page.press("Enter");
      expect(
        yield* page.shows("[data-slot=saved-views] a[aria-current=page]"),
      ).toContain("Invoice amounts");
      yield* page.navigate(`${dashboard}/deliveries`);
      yield* page.says("Invoice amounts");
      yield* page.click("[data-slot=saved-views] a");
      yield* eventually(
        Effect.flatMap(page.address, (address) =>
          holds("the view's list", address, (at) =>
            at.includes("/requests?columns=amount"),
          ),
        ),
        { what: "the saved view to open its list", within: "5 seconds" },
      );
      yield* page.says("4900");
      expect(
        yield* page.shows("[data-slot=saved-views] a[aria-current=page]"),
      ).toContain("Invoice amounts");

      // The strip's search, from anywhere with Ctrl+K, opens Requests
      // searching bodies and headers: a field of the body finds the row,
      // and the list says the term back (docs/inspecting, "Searching").
      yield* page.press("k", { ctrl: true });
      yield* page.type("amount:4900");
      yield* page.press("Enter");
      yield* eventually(
        Effect.flatMap(page.address, (address) =>
          holds("the search in the address", address, (at) =>
            decodeURIComponent(at).includes("q=amount:4900"),
          ),
        ),
        { what: "the strip's search to open Requests", within: "5 seconds" },
      );
      expect(yield* page.shows("[data-slot=search-terms]")).toContain(
        "amount is 4900",
      );
      yield* page.says("/stripe/invoices");
      // The list's own search field is the same search; one that matches
      // nothing says so, and one that does not read says why.
      yield* page.fill("input[name=q]", "amount:1");
      yield* page.press("Enter");
      yield* page.says("No requests match");
      yield* page.fill("input[name=q]", "a..b:1");
      yield* page.press("Enter");
      expect(yield* page.shows("[data-slot=search-error]")).toContain(
        "is not a field's path",
      );

      // The overview counts it, and Connections shows the routing applied.
      yield* page.navigate(dashboard);
      yield* page.says("Requests received");
      expect(yield* page.shows("[data-slot=stat-value]")).toBe("1");
      yield* page.navigate(`${dashboard}/connections`);
      // Each destination is named by its address, in its row.
      yield* page.says(acme.hook(receiver));
      yield* page.says("durablehooks.config.ts");

      // The dashboard asked nobody but its own origin for anything, apart
      // from the font its policy allows.
      const allowed = new Set([new URL(open.webUrl).origin, ...fontOrigins]);
      expect(
        (yield* page.requests).filter(
          (request) =>
            !request.url.startsWith("data:") &&
            !allowed.has(new URL(request.url).origin),
        ),
      ).toEqual([]);
    }),
);

inChrome(
  "a webhook shows in the open Requests list as it arrives, pushed, not polled",
  (chromePath) =>
    Effect.gen(function* () {
      const open = yield* OpenStack;
      const environment = yield* Names.environment;
      const page = yield* Chrome.launch(chromePath);
      yield* page.navigate(`${open.webUrl}/app/env/${environment}/requests`);
      yield* page.says("No requests yet");
      // Live once the socket is up: from then on nothing is polled.
      yield* page.says("Live");
      expect(yield* page.shows("[data-live]")).toBe("Live");

      const path = `/stripe/pushed-${yield* Names.word(6)}`;
      const sent = yield* Http.send(
        "POST",
        `${open.ingestUrl}/in/${environment}${path}`,
        { json: { type: "invoice.paid" } },
      );
      expect(sent.status).toBe(200);
      // Well inside the minute a list waits before reading again on its
      // own: only the push can have shown it.
      yield* page.says(path, "10 seconds");
      expect(yield* page.shows("[data-live]")).toBe("Live");
    }),
);

inChrome(
  "the bar names the machine dh listen runs on, while it listens",
  (chromePath) =>
    Effect.scoped(
      Effect.gen(function* () {
        const open = yield* OpenStack;
        const environment = yield* Names.environment;
        const dh = yield* Dh.make({ local: open, environment });
        const machine = `box-${yield* Names.word(6)}`;
        const listening = yield* dh.start(
          "listen",
          "--local",
          "--name",
          machine,
        );
        yield* listening.line(/^Listening to /, "30 seconds");

        const page = yield* Chrome.launch(chromePath);
        yield* page.navigate(`${open.webUrl}/app/env/${environment}`);
        yield* page.shows("[data-slot=stack-environment]");
        yield* page.says(machine);
        yield* page.says("online");
      }),
    ),
);
