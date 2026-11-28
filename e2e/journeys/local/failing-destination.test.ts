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
 * While one delivery waits on a destination that does not answer, the
 * dispatcher takes no other batch, so deliveries to other destinations are
 * late (e2e/README.md, "What this suite found"). That is an expected
 * failure here too.
 */
import { expect } from "bun:test";
import { type Duration, Effect, Schema } from "effect";
import type { Behavior } from "../../acme/Wire.ts";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import { journey } from "../../support/Journey.ts";
import { attemptsUntilFailed, OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";
import * as Ports from "../../support/Ports.ts";

const Accepted = Schema.fromJsonString(
  Schema.Struct({ id: Schema.String, deliveries: Schema.Array(Schema.String) }),
);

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
    const [answer] = emitted.answers;
    expect(answer).toMatchObject({ status: 200 });
    const { deliveries } = yield* Schema.decodeUnknownEffect(Accepted)(
      answer !== undefined && "body" in answer ? answer.body : "",
    );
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
    return { detail, shown: shown.stdout, dh };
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
    expect(page.count).toBe(1);
  }),
  {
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
    expect(shown).toMatch(/closed|reset|hung up|ended/i);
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
    expect(shown).toMatch(/refused/i);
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
