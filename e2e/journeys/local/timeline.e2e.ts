/**
 * A developer opens a signed webhook's page in the dashboard and reads its
 * timeline: it was verified as Stripe, routed to two destinations, and
 * delivered to both, one of them only on its second attempt. They choose
 * the attempt that failed and read what their app answered and what
 * Durablehooks added to what it sent.
 *
 * The documented promises (docs/timeline.md; the docs' "Inspecting
 * requests", "A request's timeline"):
 * - The timeline's rows say where the webhook got to, a stage's state in
 *   a word: Verify, Route, then Deliver.
 * - The timeline has a lane per delivery, under its destination's name,
 *   with every attempt in it, each named in words a screen reader reads,
 *   the wait before a retry included, and how the delivery stands.
 * - Choosing a stage's row or an attempt puts it in the address.
 * - An attempt's detail gives its response, and what was added to the
 *   request's own headers: every signature described by its secret's last
 *   four, and never its value.
 * - Narrower than a tablet, each lane is a list of its attempts.
 *
 * The stacks these journeys run on retry 20 ms apart
 * (`DURABLEHOOKS_RETRY_SECONDS`), so the failing destination's retry comes
 * at once.
 */
import { expect } from "e2e";
import { createHmac } from "node:crypto";
import { Effect, Schema } from "effect";
import { Acme } from "../../support/Acme.ts";
import { type Page } from "../../support/Page.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import { browserJourney } from "../../support/BrowserJourney.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

const secret = "whsec_timeline_journey_secret_4e1d";
const body = '{"id":"evt_timeline_1","type":"invoice.paid"}';

/** Stripe's header for the body, signed now with `key`. */
const stripeSignature = (key: string) => {
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", key).update(`${t}.${body}`).digest("hex");
  return `stripe-signature: t=${t},v1=${v1}`;
};

/** The words a screen reader hears for each attempt of a lane, in order. */
const attemptsHeard = (page: Page, within: string, lane: string) =>
  Effect.flatMap(
    page.evaluate(
      `[...document.querySelectorAll(${JSON.stringify(`${within} [data-lane="${lane}"] button[aria-label^="Attempt "]`)})].map((each) => each.getAttribute("aria-label"))`,
    ),
    Schema.decodeUnknownEffect(Schema.Array(Schema.String)),
  );

/** Waits until a lane's attempts, as they are heard, pass `check`. */
const laneHeard = (
  page: Page,
  within: string,
  lane: string,
  what: string,
  check: (heard: ReadonlyArray<string>) => boolean,
) =>
  eventually(
    Effect.flatMap(attemptsHeard(page, within, lane), (heard) =>
      holds(what, heard, check),
    ),
    { what, within: "30 seconds", every: "250 millis" },
  );

/** Waits until the page's address says what is chosen. */
const addressHas = (page: Page, chosen: RegExp) =>
  eventually(
    Effect.flatMap(page.address, (address) =>
      holds(`the address to match ${chosen}`, address, (at) => chosen.test(at)),
    ),
    {
      what: `the address to match ${chosen}`,
      within: "10 seconds",
      every: "100 millis",
    },
  );

browserJourney(
  "a developer reads a signed webhook's timeline: verified, routed to two destinations, one delivered after a retry, and the failed attempt's detail",
  (page) =>
    Effect.gen(function* () {
      const open = yield* OpenStack;
      const acme = yield* Acme;
      const environment = yield* Names.environment;
      const billing = yield* Names.receiver("billing");
      const app = yield* Names.receiver("app");
      // The billing app fails the first request, then recovers.
      yield* acme.script(billing, { failFirst: 1 });
      const dh = yield* Dh.make({
        local: open,
        environment,
        env: { STRIPE_WEBHOOK_SECRET: secret },
      });
      yield* dh.write(
        "durablehooks.config.ts",
        `export default ${JSON.stringify({
          sources: { stripe: { verify: "stripe" } },
          destinations: {
            billing: { url: acme.hook(billing) },
            app: { url: acme.hook(app) },
          },
          connections: [
            { source: "stripe", destination: "billing" },
            { source: "stripe", destination: "app" },
          ],
        })};\n`,
      );
      const event = yield* dh.write("event.json", body);
      expect((yield* dh.run("apply")).code).toBe(0);
      expect(
        (yield* dh.run(
          "secrets",
          "set",
          "stripe",
          "--from-env",
          "STRIPE_WEBHOOK_SECRET",
        )).code,
      ).toBe(0);

      const sent = yield* dh.run(
        "send",
        "stripe",
        "-d",
        `@${event}`,
        "-H",
        stripeSignature(secret),
      );
      expect(sent.code).toBe(0);
      const [, requestId = ""] =
        /^Received {4}(req_\w+) {2}verified \(stripe\)$/m.exec(sent.stdout) ??
        [];
      expect(requestId).not.toBe("");
      // Two deliveries: one beside `Deliveries`, one beneath it.
      expect(sent.stdout).toMatch(/^Deliveries {2}dlv_\w+\n {12}dlv_\w+$/m);

      // The billing app was sent it twice, the app once.
      const toBilling = yield* acme.received(billing, {
        wait: 2,
        timeout: 30_000,
      });
      expect(toBilling.count).toBe(2);
      expect(
        (yield* acme.received(app, { wait: 1, timeout: 30_000 })).count,
      ).toBe(1);
      const billingSecret = yield* dh.run(
        "secrets",
        "reveal",
        "--destination",
        "billing",
      );
      expect(billingSecret.code).toBe(0);
      const billingLastFour = billingSecret.stdout.trim().slice(-4);

      // On a desktop's screen, open the timeline's axis, a
      // row per stage with its state in a word, and no strip of stages
      // above it.
      yield* page.resize(1280, 900);
      const requestPage = `${open.webUrl}/app/env/${environment}/requests/${requestId}`;
      yield* page.navigate(requestPage);
      yield* page.shows('[aria-label="Copy for agent"]', "10 seconds");
      // What Copy for agent puts on the clipboard, read where it is put:
      // nothing failed, so no steps, and none of the sender's or the
      // person's own text.
      yield* page.evaluate(
        `navigator.clipboard.writeText = (text) => { window.copiedForAgent = text; return Promise.resolve(); }`,
      );
      yield* page.click('[aria-label="Copy for agent"]');
      const copied = yield* eventually(
        Effect.flatMap(page.evaluate("window.copiedForAgent ?? ''"), (text) =>
          holds("a copied prompt", String(text), (t) => t !== ""),
        ),
        { what: "a copied prompt", within: "5 seconds", every: "100 millis" },
      );
      expect(copied).toContain(`Durablehooks request ${requestId}: verified.`);
      expect(copied).toContain("Nothing failed. Do not replay.");
      expect(copied).toContain(`dh timeline ${requestId} --summary --json`);
      for (const text of ["stripe", "billing", "http", "invoice.paid"]) {
        expect(copied).not.toContain(text);
      }
      const summary = yield* dh.run(
        "timeline",
        requestId,
        "--summary",
        "--json",
      );
      expect(summary.code).toBe(0);
      expect(summary.stdout).toContain("delivered");
      const trace = Schema.decodeUnknownSync(
        Schema.fromJsonString(
          Schema.Struct({
            deliveries: Schema.Array(
              Schema.Struct({
                attempts: Schema.Int,
                omittedAttempts: Schema.Int,
                history: Schema.Array(
                  Schema.Struct({
                    number: Schema.Int,
                    responseStatus: Schema.Int,
                    durationMs: Schema.Number,
                  }),
                ),
              }),
            ),
          }),
        ),
      )(summary.stdout);
      const retried = trace.deliveries.find((d) => d.attempts === 2);
      expect(retried?.omittedAttempts).toBe(0);
      expect(retried?.history.map((a) => [a.number, a.responseStatus])).toEqual(
        [
          [1, 500],
          [2, 200],
        ],
      );
      expect(summary.stdout).not.toContain("http");
      expect(summary.stdout).not.toContain("invoice.paid");
      yield* page.shows('[data-slot=timeline-list] [data-lane="billing"]');
      yield* page.click("[data-slot=timing-toggle]");
      const axis = "[data-slot=timeline-axis]";
      expect(
        yield* page.shows(
          `${axis} [data-stage=verify][data-state=done] [data-slot=stage-state]`,
          "20 seconds",
        ),
      ).toBe("Verified");
      expect(
        yield* page.shows(
          `${axis} [data-stage=route][data-state=done] [data-slot=stage-state]`,
        ),
      ).toBe("Routed");
      expect(
        yield* page.evaluate(
          `!!document.querySelector("[data-slot=pipeline]")`,
        ),
      ).toBe(false);
      yield* page.shows(
        `${axis} [data-lane="billing"][data-state=done]`,
        "30 seconds",
      );
      yield* page.shows(`${axis} [data-lane="app"][data-state=done]`);

      // A lane per destination: billing's first attempt answered 500 and
      // was tried again after a wait, and its second went in; the app's
      // went in at once.
      const billingAttempts = yield* laneHeard(
        page,
        axis,
        "billing",
        "billing's lane to have a failed attempt and a retry that went in",
        (heard) =>
          heard.length === 2 &&
          /^Attempt 1: 500, /.test(heard[0] ?? "") &&
          /^Attempt 2: 200, .+, after a wait of /.test(heard[1] ?? ""),
      );
      expect(billingAttempts).toHaveLength(2);
      const appAttempts = yield* attemptsHeard(page, axis, "app");
      expect(appAttempts).toHaveLength(1);
      expect(appAttempts[0]).toMatch(/^Attempt 1: 200, /);
      expect(appAttempts[0]).not.toContain("after a wait");
      const lanes = yield* Effect.flatMap(
        page.evaluate(
          `[...document.querySelectorAll("${axis} [data-lane]")].map((each) => each.getAttribute("aria-label"))`,
        ),
        Schema.decodeUnknownEffect(Schema.Array(Schema.String)),
      );
      expect([...lanes].sort()).toEqual([
        "app: Delivered",
        "billing: Delivered",
      ]);

      // Verify, chosen: its detail, and the address that links to it.
      yield* page.click(`${axis} button[aria-label="Verify: Verified"]`);
      yield* page.shows("[data-slot=verification]", "10 seconds");
      yield* page.says("ending 4e1d");
      yield* page.says("Checked on arrival");
      yield* addressHas(page, /[?&]step=verify\b/);

      // The attempt that failed, chosen on its lane.
      yield* page.click(
        `${axis} [data-lane="billing"] button[aria-label^="Attempt 1: 500"]`,
      );
      const card = yield* page.shows("[data-slot=attempt]", "10 seconds");
      expect(card).toContain("Attempt 1 of 2 to billing");
      yield* addressHas(page, /[?&]attempt=att_\w+/);
      expect(
        yield* page.shows(
          "[data-slot=attempt] [data-slot=response-status]",
          "10 seconds",
        ),
      ).toContain("500");
      yield* page.click("[data-slot=delivery-headers]");
      // What was added: ours signed with the destination's secret, and
      // Stripe's made fresh with the source's, each by its last four.
      yield* page.says(
        `Signed with your destination's secret ending ${billingLastFour}`,
        "10 seconds",
      );
      yield* page.says(
        "Stripe signature made fresh with the source's secret ending 4e1d",
      );
      // That a signature is never shown is the heading's tooltip.
      yield* page.shows(
        '[data-slot=attempt] button[aria-label="About signatures"]',
      );
      // And none of either signature the app was sent is on the page,
      // nor either secret.
      const shown = yield* page.body;
      for (const arrived of toBilling.requests) {
        const ours = arrived.headers["webhook-signature"] ?? "";
        const stripes = arrived.headers["stripe-signature"] ?? "";
        expect(ours).not.toBe("");
        expect(stripes).not.toBe("");
        for (const value of [
          ours,
          ...ours.split(" ").map((entry) => entry.replace(/^v1,/, "")),
          /v1=([0-9a-f]+)/.exec(stripes)?.[1] ?? stripes,
        ]) {
          expect(shown).not.toContain(value);
        }
      }
      expect(shown).not.toContain(secret);
      expect(shown).not.toContain(billingSecret.stdout.trim());

      // On a phone's screen, the stages are rows to choose, and each lane
      // is a list of what happened in it.
      yield* page.resize(420, 760);
      const list = "[data-slot=timeline-list]";
      yield* page.click(`${list} button[aria-label="Route: Routed"]`);
      yield* page.shows("[data-slot=route]", "10 seconds");
      yield* addressHas(page, /[?&]step=route\b/);
      yield* page.says("Attempt 1 · 500", "10 seconds");
      yield* page.says("Attempt 2 · 200");
      const listed = yield* laneHeard(
        page,
        list,
        "billing",
        "billing's list to name both its attempts",
        (heard) => heard.length === 2,
      );
      expect(listed[1]).toMatch(/after a wait of /);
    }),
  { timeout: 120_000 },
);
