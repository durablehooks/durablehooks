/**
 * A developer's app is down, slow, or not there, and a webhook is routed to
 * it.
 *
 * The documented promise: each webhook is sent to every connected
 * destination, and every attempt is recorded with its status, timing and
 * the start of the response. A failed attempt is tried again on a schedule
 * of waits, and a delivery whose last attempt fails ends `failed`, every
 * attempt saying why, in words a person can act on. Every outcome that is
 * not a 2xx is retried. The waits are hours apart when deployed; the stacks
 * these journeys run on are given two of a second each
 * (`DURABLEHOOKS_RETRY_SECONDS`), so a failing app is tried
 * `attemptsUntilFailed` times, three, and the delivery fails in seconds.
 * Each request says which attempt it is, in `x-durablehooks-attempt`, and
 * `dh deliveries get` says how many attempts a failed delivery had.
 *
 * How long a destination has to answer is its `timeoutSeconds`, from 1 to
 * 30, and 30 when it does not say (README, "Against a deployed stack"). The timeout
 * journey gives its app one second, so it waits one second.
 *
 * Its failures are grouped as an issue (docs: "Issues"): the first failed
 * attempt to a destination opens one of its kind (`500`, `timeout`,
 * `unreachable`), the sidebar's Issues counts it, and the next delivery to
 * it that succeeds resolves it. With a webhook set for alerts (docs:
 * "Alerts", `dh alerts set --webhook-url`), the issue opening is posted
 * there as JSON in a Slack incoming webhook's shape, and so is its being
 * resolved; `dh alerts get` shows the webhook by its host and last four
 * only.
 *
 * While one delivery waits on a destination that does not answer, the
 * dispatcher takes no other batch, so deliveries to other destinations are
 * late (e2e/README.md, "What this suite found"). That is an expected
 * failure here too, on a stack of the journey's own, so that nothing else
 * sent to the stack decides whether it shows.
 */
import { expect } from "bun:test";
import { type Duration, Effect, Schema } from "effect";
import type { Behavior } from "../../acme/Wire.ts";
import * as Accepted from "../../support/Accepted.ts";
import { Acme } from "../../support/Acme.ts";
import * as Chrome from "../../support/Chrome.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import { inChrome } from "../../support/InChrome.ts";
import { gap, journey } from "../../support/Journey.ts";
import { attemptsUntilFailed, OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";
import * as Ports from "../../support/Ports.ts";

/** `dh deliveries get --json`: a delivery and its attempts. */
const DeliveryDetail = Schema.Struct({
  delivery: Schema.Struct({
    id: Schema.String,
    status: Schema.String,
    responseStatus: Schema.NullOr(Schema.Number),
  }),
  attempts: Schema.Array(
    Schema.Struct({
      number: Schema.Number,
      durationMillis: Schema.Number,
      outcome: Schema.Struct({
        _tag: Schema.String,
        status: Schema.optionalKey(Schema.Number),
        reason: Schema.optionalKey(Schema.String),
        afterMillis: Schema.optionalKey(Schema.Number),
      }),
    }),
  ),
});
type DeliveryDetail = typeof DeliveryDetail.Type;

/** `dh issues list --json`: only what these journeys look at. */
const IssuePage = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      destination: Schema.String,
      kind: Schema.String,
      state: Schema.String,
      attemptsFailed: Schema.Number,
      deliveriesAffected: Schema.Number,
      resolved: Schema.NullOr(
        Schema.Struct({
          _tag: Schema.String,
          deliveryId: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  ),
  live: Schema.Struct({ count: Schema.Number, more: Schema.Boolean }),
});

/** `dh routing --json`: only what these journeys look at. */
const Routing = Schema.Struct({
  definition: Schema.Struct({
    destinations: Schema.Record(
      Schema.String,
      Schema.Struct({
        url: Schema.String,
        timeoutSeconds: Schema.optionalKey(Schema.Number),
      }),
    ),
  }),
});

/**
 * Routes one source to a destination, sends one webhook to it, and waits
 * until its delivery is settled. Gives the delivery, what `dh deliveries
 * get` says, and the `dh` that applied the routing.
 */
const deliverTo = (
  destination:
    string | { readonly url: string; readonly timeoutSeconds: number },
  within: Duration.Input = "45 seconds",
) =>
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const environment = yield* Names.environment;
    const dh = yield* Dh.make({ local: open, environment });
    yield* dh.write(
      "durablehooks.config.ts",
      `export default ${JSON.stringify({
        destinations: {
          app:
            typeof destination === "string"
              ? { url: destination }
              : destination,
        },
        connections: [{ source: "orders", destination: "app" }],
      })};\n`,
    );
    expect((yield* dh.run("apply")).code).toBe(0);

    const emitted = yield* acme.emit({
      to: `${open.ingestUrl}/in/${environment}/orders`,
      json: { order: 1001 },
    });
    const { deliveries } = yield* Accepted.of(emitted);
    const [id = ""] = deliveries;
    const detail: DeliveryDetail = yield* eventually(
      Effect.flatMap(
        dh.json(DeliveryDetail, "deliveries", "get", id),
        (found) =>
          holds(
            "the delivery to be settled",
            found,
            (d) => d.delivery.status !== "pending",
          ),
      ),
      { what: "the delivery to be settled", within, every: "500 millis" },
    );
    const shown = yield* dh.run("deliveries", "get", id);
    expect(shown.code).toBe(0);
    return { detail, shown: shown.stdout, dh, environment };
  });

/** A fresh receiver of Acme's, scripted. */
const scripted = (purpose: string, behavior: Behavior) =>
  Effect.gen(function* () {
    const acme = yield* Acme;
    const receiver = yield* Names.receiver(purpose);
    yield* acme.script(receiver, behavior);
    return { receiver, url: acme.hook(receiver) };
  });

/** Every attempt's number, first to last: 1 to `attemptsUntilFailed`. */
const everyAttempt = Array.from(
  { length: attemptsUntilFailed },
  (_, index) => index + 1,
);

journey(
  "an app that answers 500 is tried until the schedule runs out, every attempt recorded with the status and what the app said",
  Effect.gen(function* () {
    const acme = yield* Acme;
    const { receiver, url } = yield* scripted("down", {
      status: 500,
      body: "database is down",
    });
    const { detail, shown } = yield* deliverTo(url);
    expect(detail.delivery).toMatchObject({
      status: "failed",
      responseStatus: 500,
    });
    expect(detail.attempts.map((attempt) => attempt.number)).toEqual(
      everyAttempt,
    );
    for (const attempt of detail.attempts) {
      expect(attempt.outcome).toMatchObject({ _tag: "Responded", status: 500 });
    }
    expect(shown).toContain("failed");
    expect(shown).toContain("database is down");
    expect(shown.split("\n")[0]).toMatch(
      new RegExp(
        `failed +500  app \\(.+\\)  after ${attemptsUntilFailed} attempts$`,
      ),
    );
    const page = yield* acme.received(receiver);
    expect(page.count).toBe(attemptsUntilFailed);
    expect(
      page.requests.map((request) => request.headers["x-durablehooks-attempt"]),
    ).toEqual(everyAttempt.map(String));
  }),
  { concurrent: true },
);

journey(
  "an app slower than its destination's timeout is tried until the schedule runs out, each attempt timed out after that timeout",
  Effect.gen(function* () {
    const acme = yield* Acme;
    // Answers after three seconds; the destination is given one.
    const { receiver, url } = yield* scripted("slow", { delayMs: 3_000 });
    const { detail, shown, dh } = yield* deliverTo({ url, timeoutSeconds: 1 });
    expect(detail.delivery).toMatchObject({
      status: "failed",
      responseStatus: null,
    });
    expect(detail.attempts.map((attempt) => attempt.number)).toEqual(
      everyAttempt,
    );
    for (const attempt of detail.attempts) {
      expect(attempt.outcome).toMatchObject({
        _tag: "TimedOut",
        afterMillis: 1_000,
      });
      expect(attempt.durationMillis).toBeLessThan(3_000);
    }
    expect(shown).toContain("timed out after 1000ms");
    expect((yield* acme.received(receiver)).count).toBe(attemptsUntilFailed);

    // The routing says so, in words and in its JSON.
    expect((yield* dh.run("routing")).stdout).toContain(
      `-> app (${url}, timeout 1s)`,
    );
    const routing = yield* dh.json(Routing, "routing");
    expect(routing.definition.destinations["app"]).toEqual({
      url,
      timeoutSeconds: 1,
    });
  }),
  { concurrent: true },
);

journey(
  "a destination that does not answer does not hold up a delivery to another destination",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    // Does not answer for longer than its destination waits: four seconds.
    const hanging = yield* scripted("hanging", { delayMs: 30_000 });
    const prompt = yield* Names.receiver("prompt");
    const environment = yield* Names.environment;
    const dh = yield* Dh.make({ local: open, environment });
    yield* dh.write(
      "durablehooks.config.ts",
      `export default ${JSON.stringify({
        destinations: {
          hanging: { url: hanging.url, timeoutSeconds: 4 },
          prompt: { url: acme.hook(prompt) },
        },
        connections: [
          { source: "slow", destination: "hanging" },
          { source: "orders", destination: "prompt" },
        ],
      })};\n`,
    );
    expect((yield* dh.run("apply")).code).toBe(0);

    yield* acme.emit({
      to: `${open.ingestUrl}/in/${environment}/slow`,
      json: {},
    });
    // The hanging destination has its request: that delivery is being sent.
    expect(
      (yield* acme.received(hanging.receiver, { wait: 1, timeout: 20_000 }))
        .count,
    ).toBe(1);
    yield* acme.emit({
      to: `${open.ingestUrl}/in/${environment}/orders`,
      json: { order: 1003 },
    });

    // A delivery to an app that answers at once takes well under a second;
    // two is generous. It must not wait for the other destination's four.
    const page = yield* acme.received(prompt, { wait: 1, timeout: 2_000 });
    yield* gap(() => expect(page.count).toBe(1));
  }),
  {
    // On a stack of its own: the local queue sends one batch at a time, but
    // starts a second beside it once ten messages wait. On the shared stack
    // every other journey of the run (other files' too, in other workers)
    // could fill that backlog while this one's batch waits on the hanging
    // destination, so the prompt delivery went out in a second batch and the
    // gap did not show. Alone, nothing else is on its queue.
    ownStack: true,
    // Its stack starts while the file's other journeys run.
    concurrent: true,
    failing:
      "while a delivery waits on a destination that does not answer, the dispatcher takes no other batch: the other destination is sent its webhook only when the first gives up, four seconds later",
  },
);

journey(
  "an app that drops the connection is tried until the schedule runs out, each attempt recorded as unreachable",
  Effect.gen(function* () {
    const acme = yield* Acme;
    const { receiver, url } = yield* scripted("drops", { drop: true });
    const { detail, shown } = yield* deliverTo(url);
    expect(detail.delivery).toMatchObject({
      status: "failed",
      responseStatus: null,
    });
    expect(detail.attempts.map((attempt) => attempt.outcome._tag)).toEqual(
      everyAttempt.map(() => "Unreachable"),
    );
    expect(shown).toContain(`unreachable`);
    expect(shown).toContain(url);
    expect((yield* acme.received(receiver)).count).toBe(attemptsUntilFailed);
  }),
  { concurrent: true },
);

journey(
  "a destination on a closed port is tried until the schedule runs out, each attempt recorded as unreachable",
  Effect.gen(function* () {
    const url = `http://localhost:${yield* Ports.free}/hooks/nobody`;
    const { detail, shown } = yield* deliverTo(url);
    expect(detail.delivery).toMatchObject({
      status: "failed",
      responseStatus: null,
    });
    expect(detail.attempts.map((attempt) => attempt.outcome._tag)).toEqual(
      everyAttempt.map(() => "Unreachable"),
    );
    expect(shown).toContain("unreachable");
    expect(shown).toContain(url);
  }),
  { concurrent: true },
);

journey(
  "an attempt cut off by the app says the connection was closed",
  Effect.gen(function* () {
    const { url } = yield* scripted("drops", { drop: true });
    const { shown } = yield* deliverTo(url);
    yield* gap(() => expect(shown).toMatch(/closed|reset|hung up|ended/i));
  }),
  {
    concurrent: true,
    failing:
      "the attempt says only `unreachable: Transport error (POST <url>)`, the same as for a port nothing listens on",
  },
);

journey(
  "an attempt at a port nothing listens on says the connection was refused",
  Effect.gen(function* () {
    const { shown } = yield* deliverTo(
      `http://localhost:${yield* Ports.free}/hooks/nobody`,
    );
    yield* gap(() => expect(shown).toMatch(/refused/i));
  }),
  {
    concurrent: true,
    failing:
      "the attempt says only `unreachable: Transport error (POST <url>)`, the same as for a dropped connection",
  },
);

journey(
  "a failed delivery is tried again, and delivered when the app recovers",
  Effect.gen(function* () {
    const acme = yield* Acme;
    // Fails once, then answers 200.
    const { receiver, url } = yield* scripted("flaky", { failFirst: 1 });
    const { detail, shown } = yield* deliverTo(url);

    expect(detail.delivery).toMatchObject({
      status: "delivered",
      responseStatus: 200,
    });
    expect(
      detail.attempts.map((attempt) => [
        attempt.number,
        attempt.outcome.status ?? null,
      ]),
    ).toEqual([
      [1, 500],
      [2, 200],
    ]);
    expect(shown).toContain("delivered");
    const page = yield* acme.received(receiver);
    expect(page.count).toBe(2);
    expect(
      page.requests.map((request) => request.headers["x-durablehooks-attempt"]),
    ).toEqual(["1", "2"]);
    // The same delivery both times: a destination tells a retry by this.
    expect(
      new Set(
        page.requests.map(
          (request) => request.headers["x-durablehooks-delivery-id"],
        ),
      ).size,
    ).toBe(1);
  }),
  { concurrent: true },
);

inChrome(
  "an app that answers 500 opens an issue, the sidebar counts it, and the app answering again resolves it",
  (chromePath) =>
    Effect.gen(function* () {
      const open = yield* OpenStack;
      const acme = yield* Acme;
      const { receiver, url } = yield* scripted("issue", {
        status: 500,
        body: "database is down",
      });
      const { detail, dh, environment } = yield* deliverTo(url);
      expect(detail.delivery.status).toBe("failed");

      // Every attempt of it is one issue, of the kind it failed with.
      const opened = yield* dh.json(IssuePage, "issues", "list");
      expect(opened.items).toHaveLength(1);
      expect(opened.items[0]).toMatchObject({
        destination: "app",
        kind: "500",
        state: "open",
        attemptsFailed: attemptsUntilFailed,
        deliveriesAffected: 1,
      });
      expect(opened.live).toEqual({ count: 1, more: false });
      const [issue] = opened.items;
      const listed = yield* dh.run("issues", "list");
      expect(listed.stdout).toContain(`${issue?.id}  open`);

      // The dashboard counts it beside Issues, and lists it in words.
      const page = yield* Chrome.launch(chromePath);
      yield* page.navigate(`${open.webUrl}/app/env/${environment}/issues`);
      yield* page.says("Live");
      expect(yield* page.shows("[data-slot=issues-badge]")).toBe("1 open");
      yield* page.says("500 Internal Server Error");

      // The app answers again: the next delivery to it resolves the issue,
      // and the count goes.
      yield* acme.script(receiver, { status: 200 });
      const emitted = yield* acme.emit({
        to: `${open.ingestUrl}/in/${environment}/orders`,
        json: { order: 1002 },
      });
      const { deliveries } = yield* Accepted.of(emitted);
      const resolved = yield* eventually(
        Effect.flatMap(
          dh.json(IssuePage, "issues", "list", "--state", "resolved"),
          (found) =>
            holds(
              "the issue to be resolved",
              found,
              (page) => page.items.length === 1,
            ),
        ),
        { what: "the issue to be resolved", within: "30 seconds" },
      );
      expect(resolved.items[0]).toMatchObject({
        id: issue?.id,
        state: "resolved",
        resolved: { _tag: "Delivered", deliveryId: deliveries[0] },
      });
      expect(resolved.live).toEqual({ count: 0, more: false });
      yield* eventually(
        Effect.flatMap(
          page.evaluate(
            "document.querySelectorAll('[data-slot=issues-badge]').length",
          ),
          (count) => holds("the count to go", count, (n) => n === 0),
        ),
        { what: "the sidebar's count to go", within: "20 seconds" },
      );
    }),
);

/** The text of each alert a receiver was posted, in order. */
const alertTexts = (page: {
  readonly requests: ReadonlyArray<{ readonly bodyBase64: string }>;
}) =>
  page.requests.map(
    (request) =>
      (
        JSON.parse(
          new TextDecoder().decode(
            Uint8Array.from(atob(request.bodyBase64), (c) => c.charCodeAt(0)),
          ),
        ) as { text: string }
      ).text,
  );

journey(
  "with a webhook set for alerts, an app that starts answering 500 is posted there, and posted again when it answers again",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const { receiver, url } = yield* scripted("alerted", { status: 500 });
    const alerts = yield* Names.receiver("alerts");
    const alertUrl = acme.hook(alerts);
    const environment = yield* Names.environment;
    const dh = yield* Dh.make({
      local: open,
      environment,
      env: { ALERT_WEBHOOK_URL: alertUrl },
    });
    yield* dh.write(
      "durablehooks.config.ts",
      `export default ${JSON.stringify({
        destinations: { app: { url } },
        connections: [{ source: "orders", destination: "app" }],
      })};\n`,
    );
    expect((yield* dh.run("apply")).code).toBe(0);

    // The webhook is set from a variable, and shown only by its host and
    // last four.
    const set = yield* dh.run(
      "alerts",
      "set",
      "--webhook-url",
      "--from-env",
      "ALERT_WEBHOOK_URL",
    );
    expect(set.code).toBe(0);
    const shown = (yield* dh.run("alerts", "get")).stdout;
    expect(shown).toContain(new URL(alertUrl).host);
    expect(shown).toContain(alertUrl.slice(-4));
    expect(shown).not.toContain(alertUrl);

    // The app fails: its issue opening is posted, once.
    yield* acme.emit({
      to: `${open.ingestUrl}/in/${environment}/orders`,
      json: { order: 2001 },
    });
    const opened = yield* acme.received(alerts, { wait: 1, timeout: 30_000 });
    expect(alertTexts(opened)[0]).toStartWith(
      `app is failing in ${environment}: 500 Internal Server Error`,
    );
    expect(alertTexts(opened)[0]).toContain(
      `/app/env/${environment}/issues?issue=iss_`,
    );
    expect(opened.requests[0]?.headers["content-type"]).toContain(
      "application/json",
    );

    // It answers again: the next delivery resolves the issue, and that is
    // posted too.
    yield* acme.script(receiver, { status: 200 });
    yield* acme.emit({
      to: `${open.ingestUrl}/in/${environment}/orders`,
      json: { order: 2002 },
    });
    const resolved = yield* acme.received(alerts, {
      wait: 2,
      timeout: 30_000,
    });
    expect(alertTexts(resolved)[1]).toStartWith(
      `app in ${environment} is resolved: 500 Internal Server Error`,
    );

    // A test goes the same way.
    const tested = yield* dh.run("alerts", "test");
    expect(tested.code).toBe(0);
    const all = yield* acme.received(alerts, { wait: 3, timeout: 30_000 });
    expect(alertTexts(all)[2]).toContain(`A test alert for ${environment}`);
  }),
  { concurrent: true },
);
