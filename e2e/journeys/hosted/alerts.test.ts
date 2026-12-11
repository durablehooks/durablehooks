/**
 * An owner sets up who is told when a destination fails, in the hosted
 * dashboard's Settings: the workspace's members by mail, and a Slack
 * incoming webhook. They send a test alert, and it arrives both ways. The
 * webhook's address, which is its credential, is never shown back.
 *
 * The documented promises (docs/issues, "Alerts"): **Email members**
 * mails every member at an address they confirmed, where the service
 * sends mail; **Webhook** posts alerts as JSON in the shape a Slack
 * incoming webhook takes (`{"text": ..., "blocks": [...]}`); once set its
 * address is never shown again, only its host and last four characters;
 * **Send a test alert** sends one to everyone told now, the way an alert
 * is sent.
 *
 * Proven elsewhere: an issue's alert opened and resolved, the webhook
 * never answered and `no-store`, an address that is not one refused
 * (`test/integration/alerts.test.ts`); the rate rule
 * (`apps/environment/test/Alerts.test.ts`); a webhook on this machine
 * refused at set and at send on a stack that sends only to public
 * addresses (`test/integration/destinations.test.ts`); the section's every
 * state, Replace and Remove (`apps/web/test/app`); `dh alerts`
 * (`apps/cli/test`).
 *
 * It needs Chrome (`support/Chrome.ts`). Without it, it is skipped, unless
 * `DURABLEHOOKS_E2E_REQUIRE_CHROME=1`.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import { Acme } from "../../support/Acme.ts";
import * as Chrome from "../../support/Chrome.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import { inChrome, press, signInToDashboard } from "../../support/InChrome.ts";
import { HostedStack } from "../../support/LocalStack.ts";
import * as Mailbox from "../../support/Mailbox.ts";
import * as Names from "../../support/Names.ts";
import * as Owner from "../../support/Owner.ts";

const owner = Owner.once();

/** What a Slack incoming webhook is posted: only what is looked at. */
const SlackMessage = Schema.fromJsonString(
  Schema.Struct({
    text: Schema.String,
    blocks: Schema.NonEmptyArray(Schema.Struct({ type: Schema.String })),
  }),
);

/** Waits until the element's text holds `words`. */
const holdsText = (page: Chrome.Page, selector: string, words: string) =>
  eventually(
    Effect.flatMap(page.text(selector), (text) =>
      holds(`${selector} to say ${words}`, text, (t) => t.includes(words)),
    ),
    { what: `${selector} to say ${words}`, within: "20 seconds" },
  );

inChrome(
  "an owner turns on alerts by mail and to a Slack webhook in Settings, sends a test alert and it arrives both ways; the webhook is shown only by its host and last four",
  (chromePath) =>
    Effect.gen(function* () {
      const hosted = yield* HostedStack;
      const acme = yield* Acme;
      const { email, environment } = yield* owner;
      const alerting = yield* environment("alerts");
      const receiver = yield* Names.receiver("slack");
      // Shaped as a Slack incoming webhook's: its path is the credential.
      const token = yield* Names.word(24);
      const webhook = acme.hook(receiver, `/services/T0E2E/B0E2E/${token}`);
      const shown = { host: new URL(webhook).host, lastFour: token.slice(-4) };

      const page = yield* Chrome.launch(chromePath);
      yield* signInToDashboard(page, hosted.webUrl, {
        email,
        password: Owner.password,
      });
      yield* page.navigate(
        `${hosted.webUrl}/app/env/${alerting.id}/settings?section=alerts`,
      );

      // 1. The members, by mail.
      yield* holdsText(page, "[data-slot=alerts-mail]", "Off");
      yield* press(page, "Turn on");
      yield* holdsText(page, "[data-slot=alerts-mail]", "Turn off");

      // 2. The webhook: once saved, said by its host and last four alone.
      yield* page.fill("[data-slot=webhook-form] input[name=url]", webhook);
      yield* page.click("[data-slot=webhook-form] button[type=submit]");
      yield* holdsText(
        page,
        "[data-slot=alerts-webhook]",
        `Posting to ${shown.host}, ending ${shown.lastFour}`,
      );
      const everything = yield* page.text("body");
      expect(everything).not.toContain(token);
      expect(
        yield* page.evaluate(
          `[...document.querySelectorAll("input")].some((each) => each.value.includes(${JSON.stringify(token)}))`,
        ),
      ).toBe(false);

      // 3. A test alert, to both.
      yield* press(page, "Send a test alert");
      yield* page.says("A test alert is on its way", "20 seconds");

      // Posted to the webhook as Slack reads it, naming the environment.
      const posted = yield* acme.received(receiver, {
        wait: 1,
        timeout: 30_000,
      });
      expect(posted.count).toBe(1);
      const [request] = posted.requests;
      expect(request?.method).toBe("POST");
      expect(request?.path).toBe(`/services/T0E2E/B0E2E/${token}`);
      const message = yield* Schema.decodeUnknownEffect(SlackMessage)(
        Buffer.from(request?.bodyBase64 ?? "", "base64").toString(),
      );
      expect(message.text).toStartWith(`Test alert for ${alerting.name}`);

      // And mailed to the owner, the workspace's one member.
      const mailed = yield* eventually(
        Effect.suspend(() =>
          holds(
            `a test alert mailed to ${email}`,
            Mailbox.to(email).filter((mail) =>
              mail.text.includes(`Test alert for ${alerting.name}`),
            ),
            (mails) => mails.length > 0,
          ),
        ),
        { what: `a test alert mailed to ${email}`, within: "20 seconds" },
      );
      expect(mailed).toHaveLength(1);
      expect(mailed[0]?.text).not.toContain(token);
    }),
  { timeout: 120_000 },
);
