/**
 * Alerts, from the environment object's side (docs/definition.md,
 * "Alerts"): who is told is kept in the object, the webhook by its host and
 * last four and never its address; an issue that opens is told to alerts,
 * which hand an alert to the alerts queue, a message per channel; another
 * issue of the same destination within 15 minutes is held by the rate rule
 * and nothing is handed off, nor once the window ends if it is resolved by
 * then; the resolving of the issue that was told is told, and of the held
 * one nothing; a test goes the same way, and with nobody to tell there is
 * nothing to test. On the harness (`support/ObjectHarness.ts`): what the
 * queue was handed is `h.sent().alerts`, in order.
 *
 * The rate rule's own timing (one held told when the window ends) is
 * `adapters/sqlite/test/Alerts.test.ts`'s. The alerter sending them, by
 * webhook in Slack's shape and by mail to each member, is the integration
 * layer's (`test/integration/alerts.test.ts`).
 */
import { expect } from "bun:test";
import type { AlertMessage } from "@durablehooks/alerts/domain/Alert";
import { it } from "@durablehooks/testing/it";
import { Effect, Redacted } from "effect";
import * as Destinations from "./support/Destinations.ts";
import * as ObjectHarness from "./support/ObjectHarness.ts";
import { routingTo, urlOf } from "./support/Routes.ts";

/** A page as the API asks for one when told no size. */
const limit = 50;

/** A Slack incoming webhook's address: its last part is its credential. */
const hook = "https://hooks.slack.com/services/T000/B000/secretpartWXYZ";

/** Each alert handed off, as its kind and its channel, in order. */
const told = (messages: ReadonlyArray<AlertMessage>) =>
  messages.map((message) => [message.alert._tag, message.channel]);

it.effect(
  "an issue that opens is alerted by each channel, another within 15 minutes is held, and only the one told is told resolved",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      // `billing` fails at its first failed attempt.
      yield* h.client.applyRouting(
        routingTo({ billing: { url: urlOf("billing"), retries: 0 } }),
      );
      h.destinations.answer(
        urlOf("billing"),
        Destinations.status(500, { body: "still broken" }),
      );

      // Nobody is told at first, and a test has nobody to go to.
      expect(yield* h.client.alertSettings()).toMatchObject({
        mail: false,
        webhook: null,
      });
      const nothing = yield* h.client.testAlert().pipe(Effect.flip);
      expect(nothing._tag).toBe("NothingToAlert");

      // Mail and the webhook: the address is never said.
      yield* h.client.setMailAlerts(true);
      const set = yield* h.client.setAlertWebhook({
        url: Redacted.make(hook),
        setBy: "anyone",
      });
      expect(set).toMatchObject({
        mail: true,
        webhook: { host: "hooks.slack.com", lastFour: "WXYZ" },
      });
      // As it leaves the object for the API Worker.
      expect(JSON.stringify(yield* h.object.alertSettings())).not.toContain(
        "secretpart",
      );

      // The destination fails: one issue, one alert by each channel.
      const first = yield* h.receive("/stripe");
      const firstDelivery = first.deliveries[0]!;
      expect((yield* h.settled(firstDelivery)).delivery.status).toBe("failed");
      const [issue] = (yield* h.client.listIssues({ limit, state: "open" }))
        .items;
      const opened = h.sent().alerts;
      expect(told(opened).sort()).toEqual([
        ["Opened", "mail"],
        ["Opened", "webhook"],
      ]);
      for (const message of opened) {
        expect(message.environmentId).toBe(h.environmentId);
        expect(message.alert).toMatchObject({
          _tag: "Opened",
          issues: [
            {
              issueId: issue!.id,
              destination: "billing",
              kind: "500",
              attemptsFailed: 1,
              deliveriesAffected: 1,
            },
          ],
        });
      }
      // Never the webhook's address on the queue.
      expect(JSON.stringify(opened)).not.toContain("secretpart");

      // Another kind of failure of the same destination, within 15
      // minutes: an issue of its own, held, and nothing is handed off.
      yield* h.advance("1 minute");
      h.destinations.answer(
        urlOf("billing"),
        Destinations.status(503, { body: "unavailable" }),
      );
      const second = yield* h.receive("/stripe");
      yield* h.settled(second.deliveries[0]!);
      const live = yield* h.client.listIssues({ limit, state: "live" });
      expect(live.items.map((each) => each.kind).sort()).toEqual([
        "500",
        "503",
      ]);
      expect(h.sent().alerts).toHaveLength(2);

      // It answers again: both resolve, and only the one told is told.
      h.destinations.answer(urlOf("billing"), Destinations.ok);
      yield* h.client.replayDelivery(firstDelivery, "anyone");
      expect((yield* h.settled(firstDelivery)).delivery.status).toBe(
        "delivered",
      );
      expect(
        (yield* h.client.listIssues({ limit, state: "live" })).items,
      ).toEqual([]);
      const resolved = h.sent().alerts.slice(2);
      expect(told(resolved).sort()).toEqual([
        ["Resolved", "mail"],
        ["Resolved", "webhook"],
      ]);
      for (const message of resolved) {
        expect(message.alert).toMatchObject({
          _tag: "Resolved",
          byHand: false,
          issue: { issueId: issue!.id, kind: "500" },
        });
      }
      // Once the window is over, the held one, resolved by then, is told
      // nothing.
      yield* h.advance("15 minutes");
      expect(h.sent().alerts).toHaveLength(4);

      // A test, the same way, to everyone who is told.
      expect(yield* h.client.testAlert()).toEqual(["mail", "webhook"]);
      expect(told(h.sent().alerts.slice(4)).sort()).toEqual([
        ["Test", "mail"],
        ["Test", "webhook"],
      ]);

      // Removed, the webhook is handed nothing; mail stays as it was.
      expect(yield* h.client.removeAlertWebhook()).toMatchObject({
        mail: true,
        webhook: null,
      });
      expect(yield* h.client.testAlert()).toEqual(["mail"]);
      expect(told(h.sent().alerts.slice(6))).toEqual([["Test", "mail"]]);
    }),
);
