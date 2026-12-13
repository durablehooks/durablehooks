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
 * Proven a layer down: the bar naming the machine `dh listen` runs on,
 * with sign-in off (`apps/web/test/app/EnvironmentPage.test.ts`, and
 * presence as anyone in `test/integration/relay.test.ts`; in a browser,
 * `hosted/local-environment.e2e.ts`); a search that matches nothing or
 * does not read, and a column no body has
 * (`apps/web/test/app/RequestsPage.test.ts`).
 */
import { expect } from "e2e";
import { Effect } from "effect";
import { Acme } from "../../support/Acme.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import * as Http from "../../support/Http.ts";
import { fontOrigins, browserJourney } from "../../support/BrowserJourney.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

browserJourney(
  "a developer watches a webhook arrive, pushed, and be delivered, in the local dashboard; narrows the list with a column, a saved view and a search",
  (page) =>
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

      // 1. Nothing has arrived: the list says so, and that it is live,
      // once the socket is up: from then on nothing is polled.
      yield* page.navigate(`${dashboard}/requests`);
      yield* page.says("Send a webhook to this URL");
      yield* page.says("Live");
      // A capture URL to send anything to: routing names `stripe`, not
      // `inbox` (docs/definition.md, "Capture address").
      const capture = yield* page.shows("[data-slot=capture-url]");
      expect(capture.startsWith(`${open.ingestUrl}/in/`)).toBe(true);
      expect(capture.endsWith("/inbox")).toBe(true);
      expect(yield* page.shows("[data-live]")).toBe("Live");
      // With sign-in off there is no account, and the bar names the
      // stack's environment instead, sign-in off on hover.
      expect(yield* page.shows("[data-slot=stack-environment]")).toBe("local");
      expect(
        yield* page.evaluate(
          `document.querySelector("[data-slot=stack-environment]").title`,
        ),
      ).toBe("Sign-in off");

      // 2. A webhook arrives, and shows without a reload, well inside the
      // minute a list waits before reading again on its own: only the
      // push can have shown it. Then its delivery settles, and that shows
      // too.
      const sent = yield* Http.send(
        "POST",
        `${open.ingestUrl}/in/${environment}/stripe/invoices`,
        { json: { type: "invoice.paid", amount: 4900 } },
      );
      expect(sent.status).toBe(200);
      yield* page.says("/stripe/invoices", "10 seconds");
      expect(yield* page.shows("[data-live]")).toBe("Live");
      // One delivery is named by its state alone.
      yield* eventually(
        Effect.flatMap(page.text("[data-slot=row-meta]"), (meta) =>
          holds("the row delivered", meta, (text) =>
            text.endsWith("Delivered"),
          ),
        ),
        { what: "the delivery to settle", within: "40 seconds" },
      );
      // Its row is named by the type its body says (docs/inspecting).
      expect(yield* page.shows("[data-slot=event-type]")).toBe("invoice.paid");

      // 3. The request itself, beside the list: where it went, and what was
      // sent. Its address is the list's, with the request open.
      yield* page.click("[data-slot=row-link]");
      yield* page.shows("[data-slot=panel]");
      yield* page.says("billing");
      yield* page.says("Delivered");
      expect(yield* page.address).toContain(
        `/app/env/${environment}/requests?request=req_`,
      );
      yield* page.activate("tab", "Body");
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

      // 4. Columns, at the end of the filter bar, adds a path into each body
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

      // 5. Save view, at the end of the filter bar, keeps the list as it is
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

      // 6. The list's search, with Ctrl+K, searches bodies and headers:
      // a field of the body finds the row, and the list says the term back
      // (docs/inspecting, "Searching").
      yield* page.press("Control+k");
      yield* page.type("amount:4900");
      yield* page.press("Enter");
      yield* eventually(
        Effect.flatMap(page.address, (address) =>
          holds("the search in the address", address, (at) =>
            decodeURIComponent(at).includes("q=amount:4900"),
          ),
        ),
        { what: "the list's search to search", within: "5 seconds" },
      );
      expect(yield* page.shows("[data-slot=search-terms]")).toContain(
        "amount is 4900",
      );
      yield* page.says("/stripe/invoices");

      // 7. The overview counts it, and Connections shows the routing applied.
      yield* page.navigate(dashboard);
      yield* page.says("Requests received");
      expect(yield* page.shows("[data-slot=stat-value]")).toBe("1");
      yield* page.navigate(`${dashboard}/connections`);
      // Each destination is named by its address, in its row.
      yield* page.says(acme.hook(receiver));
      yield* page.says("Version 1");

      // 8. Plain text sent to the capture URL is kept and listed as
      // Captured: no handler, so no delivery, and routing is unchanged.
      const captured = yield* Http.send("POST", capture, {
        text: "hello from curl",
      });
      expect(captured.status).toBe(200);
      yield* page.navigate(`${dashboard}/requests`);
      expect(yield* page.shows("[data-slot=captured]")).toBe("Captured");
      expect(yield* page.shows("[data-slot=row-link]")).toContain("/inbox");
      yield* page.navigate(`${dashboard}/connections`);
      yield* page.says("Version 1");

      // One history, with public arrivals kept out of the outgoing view.
      const api = open.apiUrl + "/v1/environments/" + environment;
      expect(
        (yield* Http.send("POST", api + "/subscriptions", {
          json: {
            recipient: "acme",
            endpoint: "orders",
            url: acme.hook(receiver),
            events: ["order.ready"],
          },
        })).status,
      ).toBe(200);
      expect(
        (yield* Http.send("POST", api + "/events", {
          json: {
            recipient: "acme",
            type: "order.ready",
            id: "order_31",
            data: { order: 31 },
          },
        })).status,
      ).toBe(200);
      yield* page.navigate(dashboard + "/requests?origin=outgoing");
      yield* page.says("Outgoing to acme");
      expect(yield* page.shows("[data-slot=event-type]")).toBe("order.ready");
      expect(
        yield* page.evaluate(
          'document.querySelectorAll("[data-request]").length',
        ),
      ).toBe(1);
      yield* page.click("[data-slot=row-link]");
      yield* page.says("Outgoing event");
      yield* page.says("acme.orders");
      yield* page.says("Published");
      yield* page.says("Delivered");
      yield* page.navigate(dashboard + "/connections");
      yield* page.says("Outgoing · order.ready");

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
