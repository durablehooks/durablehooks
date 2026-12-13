/**
 * A developer's app was down, and is fixed. In the local dashboard they see
 * what failed, and replay it: one delivery from its request, and every
 * other failed one from the Deliveries list.
 *
 * The documented promise: a retry is what Durablehooks does on its own; a
 * replay is asked for by hand. Replaying a delivery is one more attempt of
 * that same delivery, and its lane, marked where it was replayed, says it
 * was delivered. The Deliveries list replays the failed deliveries its
 * destination and time name, once the person has confirmed how many and
 * where. Replay request sends to every destination again, the delivered
 * ones too, only once the person has confirmed it, and once, naming the
 * destinations it goes to as the environment reads them then. Replay
 * delivery on a delivery already delivered asks first too, and sends
 * nothing when dismissed. The counts beside Deliveries in the sidebar and on the State
 * filter, set to Failed, are of what is failed now, and the count beside
 * Issues of the issues open now: once a replay delivers them, none counts
 * them. The Overview's banner counts what is failed now too, and goes
 * with the last of them, though the window's failures are still history
 * (the rule and its words: `apps/web/test/app/DestinationHealth.test.ts`).
 *
 * Proven elsewhere: a delivery tried again after a wait, and how long it
 * waited, on the timeline (`timeline.e2e.ts`, and the timeline's scenes
 * in `apps/web/test/app/RequestTimeline.test.ts`); an issue opened by
 * failures and resolved by a success (`test/integration/deliver.test.ts`).
 *
 * The stacks these journeys run on retry twice, 20 ms apart
 * (`DURABLEHOOKS_RETRY_SECONDS`), so an app that is down fails a delivery
 * at once.
 */
import { expect } from "e2e";
import { Effect, Schema } from "effect";
import * as Accepted from "../../support/Accepted.ts";
import { Acme } from "../../support/Acme.ts";
import { type Page } from "../../support/Page.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import * as Http from "../../support/Http.ts";
import { browserJourney, press } from "../../support/BrowserJourney.ts";
import { attemptsUntilFailed, OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

/** What ingest answers a webhook with, as its body's text. */
const AcceptedText = Schema.fromJsonString(Accepted.Accepted);

/** `GET /v1/environments/:id/deliveries/:id`: only what is looked at. */
const DeliveryDetail = Schema.fromJsonString(
  Schema.Struct({
    delivery: Schema.Struct({ status: Schema.String }),
    attempts: Schema.Array(Schema.Struct({ number: Schema.Number })),
  }),
);

/**
 * Every link and filter on the page, by the text a person reads on it: a
 * filter reads as its name and its choice, "State Failed 2".
 */
const links = (page: Page) =>
  Effect.flatMap(
    page.evaluate(
      `[...document.querySelectorAll("a, [role=combobox]")].map((each) => each.textContent.replace(/\\s+/g, " ").trim())`,
    ),
    Schema.decodeUnknownEffect(Schema.Array(Schema.String)),
  );

/** Waits until the page's links, as a person reads them, pass `check`. */
const linksShow = (
  page: Page,
  what: string,
  check: (texts: ReadonlyArray<string>) => boolean,
) =>
  eventually(
    Effect.flatMap(links(page), (texts) => holds(what, texts, check)),
    { what, within: "20 seconds", every: "250 millis" },
  );

/**
 * A count beside Deliveries or Issues in the sidebar, or on the State
 * filter.
 */
const counted = (text: string) =>
  /^(Deliveries \d+\+? failed|Issues \d+\+? open|State Failed \d+\+?)$/.test(
    text,
  );

/**
 * What the Overview says, as a person reads it: each destination's banner,
 * and the Delivered figure.
 */
const overviewSays = (
  page: Page,
  what: string,
  check: (said: {
    readonly banners: ReadonlyArray<string>;
    readonly delivered: string;
  }) => boolean,
) =>
  eventually(
    Effect.flatMap(
      Effect.flatMap(
        page.evaluate(
          `({
            banners: [...document.querySelectorAll("[data-slot=destination-alert]")].map((each) => each.textContent.replace(/\\s+/g, " ").trim()),
            delivered: [...document.querySelectorAll("[data-slot=stat]")].map((each) => each.textContent.replace(/\\s+/g, " ").trim()).find((each) => each.startsWith("Delivered")) ?? "",
          })`,
        ),
        Schema.decodeUnknownEffect(
          Schema.Struct({
            banners: Schema.Array(Schema.String),
            delivered: Schema.String,
          }),
        ),
      ),
      (said) => holds(what, said, check),
    ),
    { what, within: "20 seconds", every: "250 millis" },
  );

/**
 * An environment whose routing sends `orders` to one receiver of Acme's,
 * answering 500, and a way to send it webhooks and read back their
 * deliveries through the API.
 */
const setUp = (source: string, destination: string) =>
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const environment = yield* Names.environment;
    const receiver = yield* Names.receiver(destination);
    yield* acme.script(receiver, { status: 500 });
    const applied = yield* Http.send(
      "PUT",
      `${open.apiUrl}/v1/environments/${environment}/routing`,
      {
        json: {
          destinations: { [destination]: { url: acme.hook(receiver) } },
          connections: [{ source, destination }],
        },
      },
    );
    expect(applied.status).toBe(200);

    const send = Effect.gen(function* () {
      const sent = yield* Http.send(
        "POST",
        `${open.ingestUrl}/in/${environment}/${source}`,
        { json: { type: "invoice.paid" } },
      );
      expect(sent.status).toBe(200);
      return yield* Schema.decodeUnknownEffect(AcceptedText)(sent.text);
    });

    /** Waits until the API says the delivery is `status`. */
    const until = (deliveryId: string, status: string) =>
      eventually(
        Effect.flatMap(
          Http.send(
            "GET",
            `${open.apiUrl}/v1/environments/${environment}/deliveries/${deliveryId}`,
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
        {
          what: `the delivery to be ${status}`,
          within: "45 seconds",
          every: "500 millis",
        },
      );

    return {
      acme,
      receiver,
      send,
      until,
      dashboard: `${open.webUrl}/app/env/${environment}`,
    };
  });

browserJourney(
  "a developer sees what failed, replays one delivery from its request and the rest from the Deliveries list, and the counts of what is failed go",
  (page) =>
    Effect.gen(function* () {
      // 1. The app is down: three webhooks, each tried until it failed.
      const down = yield* setUp("orders", "app");
      const failing = yield* down.send;
      const [one = ""] = failing.deliveries;
      const second = (yield* down.send).deliveries[0] ?? "";
      const third = (yield* down.send).deliveries[0] ?? "";
      for (const id of [one, second, third]) {
        yield* down.until(id, "failed");
      }
      yield* page.navigate(`${down.dashboard}/requests/${failing.id}`);
      yield* page.shows(
        '[data-slot=timeline-list] [data-lane="app"][data-state=failed]',
        "45 seconds",
      );
      yield* page.says(`Attempt ${attemptsUntilFailed} · 500`);
      // The sidebar counts the three failed, and the one issue they opened.
      yield* linksShow(
        page,
        "the sidebar to count three failed and one issue",
        (texts) =>
          texts.includes("Deliveries 3 failed") &&
          texts.includes("Issues 1 open"),
      );

      // 2. It is fixed, and one delivery is replayed from its request's
      // card: one more attempt, and delivered.
      yield* down.acme.script(down.receiver, { status: 200 });
      yield* page.click('button[aria-label="Replay delivery to app"]');
      yield* page.shows(
        '[data-slot=timeline-list] [data-lane="app"][data-state=done]',
        "30 seconds",
      );
      yield* page.says("Replayed");
      yield* page.says(`Attempt ${attemptsUntilFailed + 1} · 200`);
      const detail = yield* down.until(one, "delivered");
      expect(detail.attempts).toHaveLength(attemptsUntilFailed + 1);

      const asking = () =>
        page.evaluate(`!!document.querySelector("[role=alertdialog]")`);
      /** A question is open with Cancel focused; Escape closes it. */
      const dismissed = Effect.gen(function* () {
        yield* eventually(
          Effect.flatMap(
            page.evaluate(`document.activeElement?.textContent?.trim() ?? ""`),
            (focused) =>
              holds(
                "Cancel to have focus",
                focused,
                (text) => text === "Cancel",
              ),
          ),
          {
            what: "Cancel to have focus",
            within: "5 seconds",
            every: "100 millis",
          },
        );
        yield* page.press("Escape");
        yield* eventually(
          Effect.flatMap(asking(), (open) =>
            holds("the question to go", open, (shown) => !shown),
          ),
          {
            what: "the question to go",
            within: "5 seconds",
            every: "100 millis",
          },
        );
      });

      // Delivered now, Replay delivery asks first, since the handler that
      // succeeded would run again; dismissed, it sends nothing (the
      // attempts counted below are Replay request's alone).
      yield* page.click('button[aria-label="Replay delivery to app"]');
      yield* page.says("Replay the delivery to app in local?");
      yield* page.says(
        "It was already delivered. Its handler, which succeeded, runs again.",
      );
      yield* dismissed;

      // Replay request sends to every destination again, the delivered one
      // too, so it asks first: dismissed, it sends nothing; confirmed, it
      // sends once more, another attempt of the same delivery.
      const replayRequest =
        'button[aria-label="Replay request to all its destinations"]';
      yield* page.click(replayRequest);
      // Where it goes now, as the environment reads it, and that the
      // handler that succeeded runs again; Cancel first.
      yield* page.says("Replay this request in local?");
      yield* page.says("Sent now to this destination only:");
      yield* page.says("Delivered: handler runs again");
      yield* page.says("1 handler that succeeded runs again.");
      yield* dismissed;
      yield* page.click(replayRequest);
      yield* page.says("Replay this request in local?");
      yield* press(page, "Replay to app");
      yield* page.says(
        `Attempt ${attemptsUntilFailed + 2} · 200`,
        "30 seconds",
      );
      const again = yield* down.until(one, "delivered");
      expect(again.attempts).toHaveLength(attemptsUntilFailed + 2);

      // The Overview counts the two failed still, not the one replayed.
      yield* page.navigate(down.dashboard);
      yield* overviewSays(
        page,
        "the Overview to count two failed still",
        ({ banners }) =>
          banners.length === 1 &&
          (banners[0] ?? "").includes("2 failed") &&
          (banners[0] ?? "").includes("View 2 failed"),
      );

      // 3. The other two, from the Deliveries list, after saying how many.
      yield* page.navigate(
        `${down.dashboard}/deliveries?destination=app&status=failed`,
      );
      yield* page.says("Replay 2 failed", "20 seconds");
      // Two are failed now; the success resolved the issue.
      yield* linksShow(
        page,
        "the sidebar and the filter to count two failed, and no issue",
        (texts) =>
          texts.includes("Deliveries 2 failed") &&
          texts.includes("State Failed 2") &&
          texts.includes("Issues"),
      );
      yield* press(page, "Replay 2 failed");
      yield* page.says("Replay 2 failed deliveries to app?");
      yield* press(page, "Replay 2");
      yield* page.says("Replayed 2 failed deliveries.", "20 seconds");

      yield* down.until(second, "delivered");
      yield* down.until(third, "delivered");
      // Each was tried until it failed, then once more; the first once
      // more again, for the request replayed once it was confirmed, and
      // never for the question dismissed.
      const received = yield* down.acme.received(down.receiver, {
        wait: 3 * attemptsUntilFailed + 4,
        timeout: 30_000,
      });
      expect(received.count).toBe(3 * attemptsUntilFailed + 4);
      // Nothing failed is left to replay: the button goes.
      yield* eventually(
        Effect.flatMap(
          page.evaluate(
            `[...document.querySelectorAll("button")].some((each) => /^Replay \\d+\\+? failed$/.test(each.textContent.trim()))`,
          ),
          (offered) =>
            holds("the list to offer no replay", offered, (shown) => !shown),
        ),
        {
          what: "the list to offer no replay",
          within: "20 seconds",
          every: "250 millis",
        },
      );
      // Delivered, they are failed no longer: nothing counts them.
      yield* linksShow(
        page,
        "the sidebar and the filter to count nothing failed",
        (texts) =>
          texts.includes("Deliveries") &&
          texts.includes("State Failed") &&
          !texts.some(counted),
      );
      // Nor does the Overview: no banner, and each delivery is delivered.
      yield* page.navigate(down.dashboard);
      yield* overviewSays(
        page,
        "the Overview to show nothing failed and all delivered",
        ({ banners, delivered }) =>
          banners.length === 0 && delivered.includes("100%"),
      );
    }),
  { timeout: 150_000 },
);
