/**
 * A developer whose Stripe source was given the wrong secret finds out in
 * the dashboard why a webhook was held, sets the right secret there, and
 * checks the webhook again; then sends a test event from the source's
 * screen, and reveals the signing secret a destination's deliveries carry.
 *
 * The documented promises (docs/signatures.md, "The dashboard"):
 * - A held request's screen opens on its Verify stage, which says it is
 *   held, why (the reason in the service's words, naming the secret it
 *   tried by its last four), and offers Set secret and Check again, not
 *   Replay; its timeline says it is not routed until it passes a check.
 * - The source's screen sets its secret from a form, and says what it now
 *   verifies with, by the last four.
 * - Check again delivers a held request that now passes, and says so.
 * - Send test event sends one of the provider's events, signed with the
 *   source's own secret, and shows it verified.
 * - A destination's signing secret is revealed on demand, and is the one
 *   `dh secrets reveal` prints.
 *
 * The first webhook is signed here, as Stripe signs.
 *
 * It needs Chrome (`support/Chrome.ts`). Without it, it is skipped, unless
 * `DURABLEHOOKS_E2E_REQUIRE_CHROME=1`.
 */
import { expect } from "bun:test";
import { createHmac } from "node:crypto";
import { Effect } from "effect";
import { Acme } from "../../support/Acme.ts";
import * as Chrome from "../../support/Chrome.ts";
import * as Dh from "../../support/Dh.ts";
import { inChrome, submit } from "../../support/InChrome.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

const secret = "whsec_dashboard_right_secret_7c2e";
const wrongSecret = "whsec_dashboard_wrong_secret_5a9b";
const body = '{"id":"evt_dash_1","type":"invoice.paid"}';

/** Stripe's header for the body, signed now with `key`. */
const stripeSignature = (key: string) => {
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", key).update(`${t}.${body}`).digest("hex");
  return `stripe-signature: t=${t},v1=${v1}`;
};

inChrome(
  "a webhook held for a wrong secret is put right from the dashboard, a test event is sent from it, and a destination's signing secret is revealed",
  (chromePath) =>
    Effect.gen(function* () {
      const open = yield* OpenStack;
      const acme = yield* Acme;
      const environment = yield* Names.environment;
      const receiver = yield* Names.receiver("app");
      const dh = yield* Dh.make({
        local: open,
        environment,
        env: { WRONG_SECRET: wrongSecret },
      });
      yield* dh.write(
        "durablehooks.config.ts",
        `export default ${JSON.stringify({
          sources: { stripe: { verify: "stripe" } },
          destinations: { app: { url: acme.hook(receiver) } },
          connections: [{ source: "stripe", destination: "app" }],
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
          "WRONG_SECRET",
        )).code,
      ).toBe(0);

      // Signed with the right secret, while the source has the wrong one.
      const sent = yield* dh.run(
        "send",
        "stripe",
        "-d",
        `@${event}`,
        "-H",
        stripeSignature(secret),
      );
      expect(sent.code).toBe(1);
      const [, heldId = ""] =
        /^Ingest answered 401: held as (req_\w+)$/m.exec(sent.stderr) ?? [];
      expect(heldId).not.toBe("");

      const dashboard = `${open.webUrl}/app/env/${environment}`;
      const page = yield* Chrome.launch(chromePath);

      // The request's page says it is held, and why.
      yield* page.navigate(`${dashboard}/requests/${heldId}`);
      yield* page.says(
        "Held: it failed verification as Stripe, so it was not delivered.",
        "20 seconds",
      );
      yield* page.says("No signature matched the secret ending 5a9b.");
      // It is given no delivery until it passes a check.
      yield* page.says("Not routed until it passes a check");
      const replayOffered = yield* page.evaluate(
        `!!document.querySelector('button[aria-label="Replay this request"]')`,
      );
      expect(replayOffered).toBe(false);

      // Set secret leads to the source's screen, where the secret is set.
      yield* page.click('[data-slot=verification] a[href$="/sources/stripe"]');
      yield* page.says("Connect Stripe", "20 seconds");
      yield* submit(page, { secret }, "[data-slot=secret-form]");
      yield* page.says(
        "Set. stripe now verifies with the secret ending 7c2e",
        "20 seconds",
      );

      // Checked again, it passes and is delivered.
      yield* page.navigate(`${dashboard}/requests/${heldId}`);
      yield* page.shows(
        'button[aria-label="Check this request again"]',
        "20 seconds",
      );
      yield* page.click('button[aria-label="Check this request again"]');
      yield* page.says("Verified, and delivered", "20 seconds");
      yield* page.says("Verified as Stripe, with the secret ending 7c2e.");
      const delivered = yield* acme.received(receiver, {
        wait: 1,
        timeout: 30_000,
      });
      expect(delivered.count).toBe(1);

      // A test event, from the source's screen: verified, and delivered.
      yield* page.navigate(`${dashboard}/sources/stripe`);
      yield* page.shows("[data-slot=test-event-form]", "20 seconds");
      yield* page.click("[data-slot=test-event-form] button[type=submit]");
      yield* page.says("Received, verified, with 1 delivery", "20 seconds");
      const both = yield* acme.received(receiver, {
        wait: 2,
        timeout: 30_000,
      });
      expect(both.count).toBe(2);

      // A destination's signing secret, revealed: the one dh prints.
      yield* page.navigate(`${dashboard}/connections`);
      yield* page.shows(
        `button[aria-label="Reveal app's signing secret"]`,
        "20 seconds",
      );
      yield* page.click(`button[aria-label="Reveal app's signing secret"]`);
      const shown = yield* page.shows(
        "[data-slot=signing-secret] [data-slot=secret]",
        "20 seconds",
      );
      const revealed = yield* dh.run(
        "secrets",
        "reveal",
        "--destination",
        "app",
      );
      expect(revealed.code).toBe(0);
      expect(shown.trim()).toBe(revealed.stdout.trim());
      expect(shown.trim()).toMatch(/^whsec_/);
    }),
);
