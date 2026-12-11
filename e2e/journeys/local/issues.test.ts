/**
 * A developer's two apps are failing. Each failure is one issue, which
 * they deal with: one in the dashboard's Issues screen, acknowledged and
 * then resolved from its panel, and the other from the terminal with
 * `dh issues`, which the dashboard, still open, shows as it happens.
 *
 * The documented promises (docs/issues): a destination's failures of one
 * kind are one issue, opened by the first failed attempt; **Issues** in
 * the sidebar counts those open or acknowledged now, and lists them;
 * an issue opened beside the list is **Open**, **Acknowledge** makes it
 * **Acknowledged** and it stays in the list, **Resolve** closes it for
 * good and the list of live ones drops it. From the terminal, `dh issues
 * list --state live` lists the live ones a line each (id, state,
 * destination, kind), `ack` and `resolve` print the issue as it now
 * stands, and `get` says it was resolved by hand.
 *
 * Proven elsewhere: an issue opened in `dh tail` and resolved by a
 * delivery that succeeds (`send-and-tail.test.ts`); the sidebar's count
 * going once a replay delivers (`dashboard-replay.test.ts`); every state
 * of the screen, the filter and the panel's keys
 * (`apps/web/test/app/Issues.test.ts`); the kinds, the counting, and a
 * resolved issue never opened again (`apps/environment/test/Issues.test.ts`,
 * `adapters/sqlite/test/Issues.test.ts`); how `dh issues` words each
 * line, and its refusals (`apps/cli/test`).
 *
 * It needs Chrome (`support/Chrome.ts`). Without it, it is skipped, unless
 * `DURABLEHOOKS_E2E_REQUIRE_CHROME=1`.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import * as Accepted from "../../support/Accepted.ts";
import { Acme } from "../../support/Acme.ts";
import * as Chrome from "../../support/Chrome.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import * as Http from "../../support/Http.ts";
import { inChrome, press } from "../../support/InChrome.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

/** What ingest answers a webhook with, as its body's text. */
const AcceptedText = Schema.fromJsonString(Accepted.Accepted);

/** `GET /v1/environments/:id/deliveries/:id`: only what is looked at. */
const DeliveryDetail = Schema.fromJsonString(
  Schema.Struct({ delivery: Schema.Struct({ status: Schema.String }) }),
);

/** The text of an element, read again until it is `words`. */
const reads = (page: Chrome.Page, selector: string, words: string) =>
  eventually(
    Effect.flatMap(page.text(selector), (text) =>
      holds(`${selector} to read ${words}`, text.trim(), (t) => t === words),
    ),
    { what: `${selector} to read ${words}`, within: "20 seconds" },
  );

/** Every link in the sidebar, as a person reads it: "Issues 2 open". */
const sidebarSays = (page: Chrome.Page, words: string) =>
  eventually(
    Effect.flatMap(
      Effect.flatMap(
        page.evaluate(
          `[...document.querySelectorAll("a")].map((each) => each.textContent.replace(/\\s+/g, " ").trim())`,
        ),
        Schema.decodeUnknownEffect(Schema.Array(Schema.String)),
      ),
      (texts) =>
        holds(`the sidebar to say ${words}`, texts, (all) =>
          all.includes(words),
        ),
    ),
    { what: `the sidebar to say ${words}`, within: "20 seconds" },
  );

inChrome(
  "two apps fail and each opens an issue: one acknowledged and resolved in the dashboard, the other with dh issues, which the dashboard shows as it happens",
  (chromePath) =>
    Effect.gen(function* () {
      const open = yield* OpenStack;
      const acme = yield* Acme;
      const environment = yield* Names.environment;
      const web = yield* Names.receiver("web");
      const jobs = yield* Names.receiver("jobs");
      yield* acme.script(web, { status: 500 });
      yield* acme.script(jobs, { status: 503 });
      const applied = yield* Http.send(
        "PUT",
        `${open.apiUrl}/v1/environments/${environment}/routing`,
        {
          json: {
            destinations: {
              web: { url: acme.hook(web) },
              jobs: { url: acme.hook(jobs) },
            },
            connections: [
              { source: "orders", destination: "web" },
              { source: "orders", destination: "jobs" },
            ],
          },
        },
      );
      expect(applied.status).toBe(200);

      // 1. A webhook both apps fail: tried until each delivery failed.
      const sent = yield* Http.send(
        "POST",
        `${open.ingestUrl}/in/${environment}/orders`,
        { json: { type: "order.created" } },
      );
      expect(sent.status).toBe(200);
      const accepted = yield* Schema.decodeUnknownEffect(AcceptedText)(
        sent.text,
      );
      expect(accepted.deliveries).toHaveLength(2);
      for (const id of accepted.deliveries) {
        yield* eventually(
          Effect.flatMap(
            Http.send(
              "GET",
              `${open.apiUrl}/v1/environments/${environment}/deliveries/${id}`,
            ),
            (answer) =>
              Effect.flatMap(
                Schema.decodeUnknownEffect(DeliveryDetail)(answer.text),
                (detail) =>
                  holds(
                    "the delivery to fail",
                    detail,
                    (d) => d.delivery.status === "failed",
                  ),
              ),
          ),
          { what: "the delivery to fail", within: "45 seconds" },
        );
      }

      // 2. In the dashboard: an issue for each, counted in the sidebar.
      const page = yield* Chrome.launch(chromePath);
      yield* page.resize(1280, 900);
      yield* page.navigate(`${open.webUrl}/app/env/${environment}/issues`);
      yield* sidebarSays(page, "Issues 2 open");
      const webIssue =
        'a[aria-label="open issue: web, 500 Internal Server Error"]';
      yield* page.shows(webIssue, "20 seconds");
      yield* page.shows(
        'a[aria-label="open issue: jobs, 503 Service Unavailable"]',
      );

      // The web app's, opened beside the list: acknowledged, it is still
      // live and still counted; resolved, it leaves the live list.
      yield* page.click(webIssue);
      yield* page.says("web: 500 Internal Server Error");
      yield* reads(page, "[data-slot=issue-state]", "Open");
      yield* press(page, "Acknowledge");
      yield* reads(page, "[data-slot=issue-state]", "Acknowledged");
      yield* page.shows(
        'a[aria-label="acknowledged issue: web, 500 Internal Server Error"]',
      );
      yield* sidebarSays(page, "Issues 2 open");
      yield* press(page, "Resolve");
      yield* reads(page, "[data-slot=issue-state]", "Resolved");
      yield* sidebarSays(page, "Issues 1 open");

      // 3. The other, from the terminal: listed alone among the live ones.
      const dh = yield* Dh.make({ local: open, environment });
      const live = yield* dh.run("issues", "list", "--state", "live");
      expect(live.code).toBe(0);
      const lines = live.stdout.split("\n").filter((line) => line !== "");
      expect(lines).toHaveLength(1);
      const [, jobsIssue = ""] =
        /^(iss_\w+) {2}open +jobs {2}503 {2}/.exec(lines[0] ?? "") ?? [];
      expect(jobsIssue).not.toBe("");

      // Acknowledged, then resolved: each prints the issue as it now is.
      const acked = yield* dh.run("issues", "ack", jobsIssue);
      expect(acked.code).toBe(0);
      expect(acked.stdout).toMatch(
        new RegExp(`^${jobsIssue}  acknowledged +jobs  503  `),
      );
      // The dashboard, open all along, is told.
      yield* page.shows(
        'a[aria-label="acknowledged issue: jobs, 503 Service Unavailable"]',
        "20 seconds",
      );
      const resolved = yield* dh.run("issues", "resolve", jobsIssue);
      expect(resolved.code).toBe(0);
      expect(resolved.stdout).toMatch(
        new RegExp(`^${jobsIssue}  resolved +jobs  503  `),
      );
      const got = yield* dh.run("issues", "get", jobsIssue);
      expect(got.stdout).toMatch(/^acknowledged {2}\S+ by /m);
      expect(got.stdout).toMatch(/^resolved {2}\S+ by hand, by /m);

      // Nothing is live: the terminal and the dashboard say so.
      const none = yield* dh.run("issues", "list", "--state", "live");
      expect(none.stdout).toBe("No live issues.\n");
      yield* page.says("No open issues", "20 seconds");
      yield* sidebarSays(page, "Issues");
    }),
  { timeout: 120_000 },
);
