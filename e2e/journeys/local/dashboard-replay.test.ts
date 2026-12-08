/**
 * A developer's app was down, and is fixed. In the local dashboard they
 * watch a delivery be tried again, and replay what failed: one delivery
 * from its request, and every failed one from the Deliveries list.
 *
 * The documented promise: a retry is what Durablehooks does on its own; a
 * replay is asked for by hand. A request's timeline shows every attempt
 * of each delivery, and while one waits for a retry, when its next
 * attempt is; an attempt that followed a failed one says how long it
 * waited. Replaying a delivery is one more attempt of that same delivery,
 * and its lane, marked where it was replayed, says it was delivered. The
 * Deliveries list replays the failed deliveries its destination and time
 * name, once the person has confirmed how many and where. The counts
 * beside Deliveries in the sidebar and on the State filter, set to Failed,
 * are of what is failed now: once a replay delivers them, neither counts
 * them.
 *
 * The stacks these journeys run on retry twice, a second apart
 * (`DURABLEHOOKS_RETRY_SECONDS`), so an app that is down fails a delivery
 * in seconds.
 *
 * It needs Chrome (`support/Chrome.ts`). Without it, it is skipped, unless
 * `DURABLEHOOKS_E2E_REQUIRE_CHROME=1`.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import * as Accepted from "../../support/Accepted.ts";
import type { Behavior } from "../../acme/Wire.ts";
import { Acme } from "../../support/Acme.ts";
import * as Chrome from "../../support/Chrome.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import * as Http from "../../support/Http.ts";
import { inChrome, press } from "../../support/InChrome.ts";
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
const links = (page: Chrome.Page) =>
  Effect.flatMap(
    page.evaluate(
      `[...document.querySelectorAll("a, [role=combobox]")].map((each) => each.textContent.replace(/\\s+/g, " ").trim())`,
    ),
    Schema.decodeUnknownEffect(Schema.Array(Schema.String)),
  );

/** Waits until the page's links, as a person reads them, pass `check`. */
const linksShow = (
  page: Chrome.Page,
  what: string,
  check: (texts: ReadonlyArray<string>) => boolean,
) =>
  eventually(
    Effect.flatMap(links(page), (texts) => holds(what, texts, check)),
    { what, within: "20 seconds", every: "250 millis" },
  );

/** A count beside Deliveries in the sidebar or on the State filter. */
const counted = (text: string) =>
  /^(Deliveries \d+\+? failed|State Failed \d+\+?)$/.test(text);

/**
 * An environment whose routing sends `source` to one receiver of Acme's,
 * scripted as `behavior`, and a way to send it webhooks and read back
 * their deliveries through the API.
 */
const setUp = (source: string, destination: string, behavior: Behavior) =>
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const environment = yield* Names.environment;
    const receiver = yield* Names.receiver(destination);
    yield* acme.script(receiver, behavior);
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

inChrome(
  "a developer watches a delivery be retried until it is delivered, and replays one that failed from its request",
  (chromePath) =>
    Effect.gen(function* () {
      // Fails once, then answers 200.
      const flaky = yield* setUp("stripe", "billing", { failFirst: 1 });
      const sent = yield* flaky.send;
      const page = yield* Chrome.launch(chromePath);
      yield* page.navigate(`${flaky.dashboard}/requests/${sent.id}`);

      // Its first attempt failed and was tried again after a wait; the
      // second went in.
      yield* page.shows(
        '[data-slot=timeline-list] [data-lane="billing"][data-state=done]',
        "30 seconds",
      );
      yield* page.says("Attempt 1 · 500");
      yield* page.says("Attempt 2 · 200");
      yield* page.shows(
        '[data-lane="billing"] button[aria-label^="Attempt 2: 200, "][aria-label*=", after a wait of "]',
      );

      // An app that is down: every attempt fails, and the delivery fails.
      const down = yield* setUp("orders", "app", { status: 500 });
      const failing = yield* down.send;
      const [deliveryId = ""] = failing.deliveries;
      yield* page.navigate(`${down.dashboard}/requests/${failing.id}`);
      yield* page.shows(
        '[data-slot=timeline-list] [data-lane="app"][data-state=failed]',
        "45 seconds",
      );
      yield* page.says(`Attempt ${attemptsUntilFailed} · 500`);

      // It is fixed, and the delivery is replayed from its card: one more
      // attempt, and delivered.
      yield* down.acme.script(down.receiver, { status: 200 });
      yield* page.click('button[aria-label="Replay the delivery to app"]');
      yield* page.shows(
        '[data-slot=timeline-list] [data-lane="app"][data-state=done]',
        "30 seconds",
      );
      yield* page.says("Replayed");
      yield* page.says(`Attempt ${attemptsUntilFailed + 1} · 200`);
      const detail = yield* down.until(deliveryId, "delivered");
      expect(detail.attempts).toHaveLength(attemptsUntilFailed + 1);
      expect((yield* down.acme.received(down.receiver)).count).toBe(
        attemptsUntilFailed + 1,
      );
    }),
);

inChrome(
  "a developer replays every failed delivery to a destination from the Deliveries list, after saying how many",
  (chromePath) =>
    Effect.gen(function* () {
      const down = yield* setUp("orders", "app", { status: 500 });
      const first = (yield* down.send).deliveries[0] ?? "";
      const second = (yield* down.send).deliveries[0] ?? "";
      yield* down.until(first, "failed");
      yield* down.until(second, "failed");
      yield* down.acme.script(down.receiver, { status: 200 });

      const page = yield* Chrome.launch(chromePath);
      yield* page.navigate(
        `${down.dashboard}/deliveries?destination=app&status=failed`,
      );
      yield* page.says("Replay 2 failed", "20 seconds");
      // Both are failed now: the sidebar and the filter count them.
      yield* linksShow(
        page,
        "the sidebar and the filter to count two failed",
        (texts) =>
          texts.includes("Deliveries 2 failed") &&
          texts.includes("State Failed 2"),
      );
      yield* press(page, "Replay 2 failed");
      yield* page.says("Replay 2 failed deliveries to app?");
      yield* press(page, "Replay 2");
      yield* page.says("Replayed 2 failed deliveries.", "20 seconds");

      yield* down.until(first, "delivered");
      yield* down.until(second, "delivered");
      // Each was tried until it failed, then once more.
      const received = yield* down.acme.received(down.receiver, {
        wait: 2 * attemptsUntilFailed + 2,
        timeout: 30_000,
      });
      expect(received.count).toBe(2 * attemptsUntilFailed + 2);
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
      // Delivered, they are failed no longer: neither the sidebar nor the
      // filter counts them.
      yield* linksShow(
        page,
        "the sidebar and the filter to count nothing failed",
        (texts) =>
          texts.includes("Deliveries") &&
          texts.includes("State Failed") &&
          !texts.some(counted),
      );
    }),
);
