/**
 * A developer whose Stripe source was given the wrong secret finds out in
 * the dashboard why a webhook was held, tests secrets against it in the
 * page, sets the one that passes and checks the webhook again from there;
 * then sends a test event from the source's screen, sends the request
 * again edited as a test event, and reveals the
 * signing secret a destination's deliveries carry.
 *
 * The documented promises (docs/signatures.md, "The dashboard"):
 * - A held request's screen opens on its Verify stage, which says it is
 *   held, why (the reason in the service's words, naming the secret it
 *   tried by its last four), and offers Set secret and Check again, not
 *   Replay; its timeline says Route was skipped, and it is not delivered.
 * - Set secret leads to the source's screen.
 * - Test a secret, on the request's page, checks a secret against the
 *   request in the browser: a wrong one fails, the right one passes, and
 *   only then is it offered to be set.
 * - Set as <source>'s secret and check again sets it and delivers the
 *   held request, and says so.
 * - Send test event sends one of the provider's events, signed with the
 *   source's own secret, and shows it verified. Before it is sent, it
 *   names the destinations it is delivered to. What it sends is one
 *   explicit choice: a custom body is sent only while **Custom body** is
 *   chosen, and once a built-in event is chosen again, the body left in
 *   its field is never sent with it.
 * - Edit and send, on a request, sends its body and headers as edited as
 *   a new test event from its source, signed by the service with the
 *   source's own secret (never offering the signature to edit), and opens
 *   the new request.
 * - A destination's signing secret is revealed on demand, and is the one
 *   `dh secrets reveal` prints.
 *
 * The first webhook is signed here, as Stripe signs.
 */
import { expect } from "e2e";
import { createHmac } from "node:crypto";
import { Effect } from "effect";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import { browserJourney } from "../../support/BrowserJourney.ts";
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

browserJourney(
  "a webhook held for a wrong secret is put right from the dashboard, a test event is sent from it, and a destination's signing secret is revealed",
  (page) =>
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
        /^Held {8}(req_\w+) \(401\)$/m.exec(sent.stderr) ?? [];
      expect(heldId).not.toBe("");

      const dashboard = `${open.webUrl}/app/env/${environment}`;

      // The request's page says it is held, and why.
      yield* page.navigate(`${dashboard}/requests/${heldId}`);
      yield* page.shows("[data-stage=verify][data-state=failed]", "20 seconds");
      yield* page.says("Held");
      yield* page.says("No signature matched the secret ending 5a9b.");
      // It is given no delivery until it passes a check: Route is skipped.
      yield* page.shows("[data-stage=route][data-state=waiting]");
      yield* page.says("Skipped");
      const replayOffered = yield* page.evaluate(
        `!!document.querySelector('button[aria-label="Replay request to all its destinations"]')`,
      );
      expect(replayOffered).toBe(false);

      // Set secret leads to the source's screen, which leads with the
      // failure and the way to put it right, not with setup steps.
      yield* page.click('[data-slot=verification] a[href$="/sources/stripe"]');
      yield* page.says("Failing verification", "20 seconds");
      yield* page.shows('[data-slot=source-rejected] a[href="#secret"]');

      // Back on the request, secrets are tested in the page: the wrong one
      // fails, and nothing is offered to set.
      yield* page.navigate(`${dashboard}/requests/${heldId}`);
      yield* page.shows(
        "[data-slot=try-secret] input[name=secret]",
        "20 seconds",
      );
      yield* page.fill(
        "[data-slot=try-secret] input[name=secret]",
        wrongSecret,
      );
      yield* page.click("[data-slot=try-secret] button[value=try]");
      yield* page.shows("[data-slot=tried][data-passed=false]", "20 seconds");
      const setOffered = yield* page.evaluate(
        `!!document.querySelector('[data-slot=try-secret] button[value=set]')`,
      );
      expect(setOffered).toBe(false);

      // The right one passes, and is set from there; the request is
      // checked again, passes, and is queued, then delivered.
      yield* page.fill("[data-slot=try-secret] input[name=secret]", secret);
      yield* page.click("[data-slot=try-secret] button[value=try]");
      yield* page.shows("[data-slot=tried][data-passed=true]", "20 seconds");
      yield* page.says("This secret verifies this request.");
      // The one it replaces is kept a day, as a roll keeps one: said in
      // the tooltip beside the button. The offer to set it comes once
      // routing is read, which a trial made in the browser can be ahead
      // of, so it is waited for.
      yield* page.shows('button[aria-label="About the secret it replaces"]');
      yield* page.click("[data-slot=try-secret] button[value=set]");
      yield* page.says("Verified, queued for delivery", "20 seconds");
      yield* page.says("Passed as Stripe · 1 delivery");
      yield* page.says("ending 7c2e");
      const delivered = yield* acme.received(receiver, {
        wait: 1,
        timeout: 30_000,
      });
      expect(delivered.count).toBe(1);

      // A test event, from the source's screen: verified, and delivered.
      // Set up, the section is folded; its head opens it.
      yield* page.navigate(`${dashboard}/sources/stripe`);
      yield* page.shows("[data-slot=test-event-toggle]", "20 seconds");
      expect(yield* page.visible("[data-slot=test-event-form]")).toBe(false);
      yield* page.click("[data-slot=test-event-toggle]");
      // What sending does, by name, before it is sent.
      yield* page.says("Delivers to app");
      yield* page.click("[data-slot=test-event-form] button[type=submit]");
      yield* page.says("Test event sent · 1 delivery", "20 seconds");
      const both = yield* acme.received(receiver, {
        wait: 2,
        timeout: 30_000,
      });
      expect(both.count).toBe(2);

      // Edit and send, from the request that was held: its body changed and
      // a header added, sent as a new test event from stripe, which the
      // service signs as Stripe does. The new request's page opens.
      const edited = '{"id":"evt_dash_1","type":"invoice.paid","amount":4200}';
      yield* page.navigate(`${dashboard}/requests/${heldId}`);
      yield* page.shows(
        'button[aria-label="Edit and send this request as a test event"]',
        "20 seconds",
      );
      yield* page.click(
        'button[aria-label="Edit and send this request as a test event"]',
      );
      yield* page.shows("[data-slot=edit-and-send-form]", "20 seconds");
      // The signature is the service's to make, so it is not offered.
      const prefilled = yield* page.inputValue(
        "[data-slot=edit-and-send-form] textarea[name=headers]",
      );
      expect(prefilled).not.toMatch(/stripe-signature/);
      yield* page.says("Signed with");
      yield* page.shows('[aria-label="Headers signing makes"]');
      yield* page.fill(
        "[data-slot=edit-and-send-form] textarea[name=body]",
        edited,
      );
      yield* page.fill(
        "[data-slot=edit-and-send-form] textarea[name=headers]",
        "content-type: application/json\nx-tenant: acme-edited",
      );
      yield* page.click("[data-slot=edit-and-send-form] button[type=submit]");
      yield* page.shows("[data-slot=test-event]", "20 seconds");
      const opened = yield* page.address;
      expect(opened).toMatch(/\/requests\/req_\w+$/);
      expect(opened).not.toContain(heldId);
      const three = yield* acme.received(receiver, {
        wait: 3,
        timeout: 30_000,
      });
      const last = three.requests.find((each) => each.number === 3);
      expect(last).toBeDefined();
      const arrived = Buffer.from(last?.bodyBase64 ?? "", "base64").toString();
      expect(arrived).toBe(edited);
      expect(last?.headers["x-durablehooks-test"]).toBe("true");
      expect(last?.headers["x-tenant"]).toBe("acme-edited");
      // Signed fresh with the source's secret, over the edited body.
      const [, t = "", v1 = ""] =
        /t=(\d+),v1=([0-9a-f]+)/.exec(
          last?.headers["stripe-signature"] ?? "",
        ) ?? [];
      expect(
        createHmac("sha256", secret).update(`${t}.${arrived}`).digest("hex"),
      ).toBe(v1);

      // A custom body, chosen explicitly. The served bytes are signed and
      // marked as a test. A link to #test-event opens the section, and
      // sends nothing.
      const custom = '{"type":"custom.event","example":true}';
      yield* page.navigate(`${dashboard}/sources/stripe#test-event`);
      yield* page.shows("[data-slot=test-event-form]", "20 seconds");
      expect(
        yield* page.visible("[data-slot=test-event-form] textarea[name=body]"),
      ).toBe(false);
      yield* page.click(
        "[data-slot=test-payload] label:has(input[value=custom])",
      );
      yield* page.fill(
        "[data-slot=test-event-form] textarea[name=body]",
        custom,
      );
      yield* page.click("[data-slot=test-event-form] button[type=submit]");
      yield* page.says("Test event sent · 1 delivery", "20 seconds");
      const fourth = (yield* acme.received(receiver, {
        wait: 4,
        timeout: 30000,
      })).requests.find((each) => each.number === 4);
      expect(Buffer.from(fourth?.bodyBase64 ?? "", "base64").toString()).toBe(
        custom,
      );
      expect(fourth?.headers["x-durablehooks-test"]).toBe("true");

      // Back to a built-in event, and another chosen: the body still in
      // its field (hidden now) is never sent with it, as #132 once did.
      yield* page.click(
        "[data-slot=test-payload] label:has(input[value=event])",
      );
      expect(
        yield* page.visible("[data-slot=test-event-form] textarea[name=body]"),
      ).toBe(false);
      yield* page.select(
        "[data-slot=test-event-form] select[name=event]",
        "invoice.paid",
      );
      yield* page.click("[data-slot=test-event-form] button[type=submit]");
      const fifth = (yield* acme.received(receiver, {
        wait: 5,
        timeout: 30000,
      })).requests.find((each) => each.number === 5);
      const fifthBody = Buffer.from(
        fifth?.bodyBase64 ?? "",
        "base64",
      ).toString();
      expect(fifthBody).not.toBe(custom);
      expect(fifthBody).not.toContain("custom.event");
      expect(JSON.parse(fifthBody)).toMatchObject({ type: "invoice.paid" });
      expect(fifth?.headers["x-durablehooks-test"]).toBe("true");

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
