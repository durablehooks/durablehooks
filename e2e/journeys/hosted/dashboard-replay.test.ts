/**
 * An owner's app was down, and is fixed. Signed in to the hosted
 * dashboard, they open the request whose delivery failed and replay it:
 * it is delivered, and the request's timeline says who asked.
 *
 * The documented promises (docs/deliveries, "Replay"; docs/timeline.md):
 * a replay is asked for by hand, from the request's page; it is one more
 * attempt of the same delivery, which its lane says was delivered; and
 * where a replay was asked for, the timeline names the member who asked,
 * by the name their account has.
 *
 * Proven elsewhere: the same replay with sign-in off, and the Deliveries
 * list's replay of every failed one (`local/dashboard-replay.test.ts`); a
 * held webhook checked again from its page (`local/dashboard-signatures`);
 * a replay asked with an API key said so on the timeline
 * (`apps/web/test/app/RequestTimeline.test.ts`); who asked for a replay
 * kept on its event and read back in the timeline
 * (`apps/environment/test/Timeline.test.ts`); another tenant's environment
 * refused as one that never was (`hosted/tenant-isolation`).
 *
 * It needs Chrome (`support/Chrome.ts`). Without it, it is skipped, unless
 * `DURABLEHOOKS_E2E_REQUIRE_CHROME=1`.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import * as Accepted from "../../support/Accepted.ts";
import { Acme } from "../../support/Acme.ts";
import * as Chrome from "../../support/Chrome.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import * as Http from "../../support/Http.ts";
import { inChrome, signInToDashboard } from "../../support/InChrome.ts";
import { attemptsUntilFailed, HostedStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";
import * as Owner from "../../support/Owner.ts";

const owner = Owner.once();

/** What ingest answers a webhook with, as its body's text. */
const AcceptedText = Schema.fromJsonString(Accepted.Accepted);

/** `GET /v1/environments/:id/deliveries/:id`: only what is looked at. */
const DeliveryDetail = Schema.fromJsonString(
  Schema.Struct({
    delivery: Schema.Struct({ status: Schema.String }),
    attempts: Schema.Array(Schema.Struct({ number: Schema.Number })),
  }),
);

inChrome(
  "a signed-in owner replays a failed delivery from its request in the hosted dashboard: delivered, and the timeline names them as who asked",
  (chromePath) =>
    Effect.gen(function* () {
      const hosted = yield* HostedStack;
      const acme = yield* Acme;
      const { api, email, environment, ingest } = yield* owner;
      const replaying = yield* environment("replay");
      const receiver = yield* Names.receiver("app");
      yield* acme.script(receiver, { status: 500 });
      const applied = yield* api(
        "PUT",
        `/v1/environments/${replaying.id}/routing`,
        {
          destinations: { app: { url: acme.hook(receiver) } },
          connections: [{ source: "orders", destination: "app" }],
        },
      );
      expect(applied.status).toBe(200);

      /** Waits until the API says the delivery is `status`. */
      const until = (deliveryId: string, status: string) =>
        eventually(
          Effect.flatMap(
            api(
              "GET",
              `/v1/environments/${replaying.id}/deliveries/${deliveryId}`,
            ),
            (answer) =>
              Effect.flatMap(
                Schema.decodeUnknownEffect(DeliveryDetail)(answer.text),
                (detail) =>
                  holds(
                    `the delivery to be ${status}`,
                    detail,
                    (d) => d.delivery.status === status,
                  ),
              ),
          ),
          { what: `the delivery to be ${status}`, within: "45 seconds" },
        );

      // 1. The app is down: a webhook tried until its delivery failed.
      const sent = yield* Http.send("POST", `${ingest(replaying)}/orders`, {
        json: { type: "invoice.paid" },
      });
      expect(sent.status).toBe(200);
      const accepted = yield* Schema.decodeUnknownEffect(AcceptedText)(
        sent.text,
      );
      const [delivery = ""] = accepted.deliveries;
      yield* until(delivery, "failed");

      // 2. Signed in, the owner opens the request: its lane failed.
      const page = yield* Chrome.launch(chromePath);
      yield* signInToDashboard(page, hosted.webUrl, {
        email,
        password: Owner.password,
      });
      yield* page.navigate(
        `${hosted.webUrl}/app/env/${replaying.id}/requests/${accepted.id}`,
      );
      yield* page.shows(
        '[data-slot=timeline-list] [data-lane="app"][data-state=failed]',
        "30 seconds",
      );

      // 3. It is fixed, and they replay it: one more attempt, delivered,
      // marked with who asked.
      yield* acme.script(receiver, { status: 200 });
      yield* page.click('button[aria-label="Replay the delivery to app"]');
      yield* page.shows(
        '[data-slot=timeline-list] [data-lane="app"][data-state=done]',
        "30 seconds",
      );
      yield* page.says("Replayed by Owner", "20 seconds");
      const detail = yield* until(delivery, "delivered");
      expect(detail.attempts).toHaveLength(attemptsUntilFailed + 1);
      const received = yield* acme.received(receiver, {
        wait: attemptsUntilFailed + 1,
        timeout: 30_000,
      });
      expect(received.count).toBe(attemptsUntilFailed + 1);
    }),
  { timeout: 120_000 },
);
