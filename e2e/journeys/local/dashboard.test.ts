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
 * It needs Chrome (`support/Chrome.ts`). Without it, it is skipped, unless
 * `DURABLEHOOKS_E2E_REQUIRE_CHROME=1`.
 */
import { expect } from "bun:test";
import { Effect } from "effect";
import { Acme } from "../../support/Acme.ts";
import * as Chrome from "../../support/Chrome.ts";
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
      // With sign-in off there is no account, and the bar says which
      // environment this is instead.
      yield* page.says("Sign-in off");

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

      // The request itself: what was sent, and where it went.
      yield* page.click("[data-slot=row-link]");
      yield* page.says('"invoice.paid"');
      yield* page.says("billing");
      yield* page.says("Delivered");
      expect(yield* page.address).toContain(
        `/app/env/${environment}/requests/req_`,
      );

      // The overview counts it, and Connections shows the routing applied.
      yield* page.navigate(dashboard);
      yield* page.says("Requests received");
      expect(yield* page.shows("[data-slot=stat-value]")).toBe("1");
      yield* page.navigate(`${dashboard}/connections`);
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
