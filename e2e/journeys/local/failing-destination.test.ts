/**
 * A developer routes a source to four apps that each fail differently: one
 * answers 500, one is slower than its destination's timeout, one drops the
 * connection, and one is not there at all. One webhook goes to all four.
 *
 * The documented promise: each webhook is sent to every connected
 * destination, and every attempt is recorded with its status, timing and
 * the start of the response. A failed attempt is tried again on a schedule
 * of waits, and a delivery whose last attempt fails ends `failed`, every
 * attempt saying why, in words a person can act on. Every outcome that is
 * not a 2xx is retried. The waits are hours apart when deployed; the stacks
 * these journeys run on are given two of 20 ms each
 * (`DURABLEHOOKS_RETRY_SECONDS`), so a failing app is tried
 * `attemptsUntilFailed` times, three, and the delivery fails at once.
 * Each request says which attempt it is, in `x-durablehooks-attempt`, and
 * `dh deliveries get` says how many attempts a failed delivery had.
 *
 * How long a destination has to answer is its `timeoutSeconds`, from 1 to
 * 30, and 30 when it does not say (README, "Against a deployed stack"). The
 * slow app's destination is given one second, so it waits one second.
 *
 * Proven a layer down: a delivery that fails once and is delivered on its
 * retry, and the issue a failing destination opens and a success resolves
 * (`test/integration/deliver.test.ts`; the Issues badge in the dashboard is
 * `dashboard-replay.test.ts`'s); the alert posted to a webhook when it opens
 * and is resolved (`test/integration/alerts.test.ts`,
 * `apps/environment/test/Alerts.test.ts`,
 * `apps/cli/test/AlertsFormat.test.ts`); and, as expected failures, that a
 * dropped connection and a refused one say so, not only "Transport error"
 * (`test/integration/deliver.test.ts`).
 *
 * While one delivery waits on a destination that does not answer, the
 * dispatcher takes no other batch, so deliveries to other destinations are
 * late (e2e/README.md, "What this suite found"). That expected failure is
 * in `test/integration/deliver.test.ts`, on a stack no other file sends
 * to.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import * as Accepted from "../../support/Accepted.ts";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import { journey } from "../../support/Journey.ts";
import { attemptsUntilFailed, OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";
import * as Ports from "../../support/Ports.ts";

/** `dh deliveries get --json`: a delivery and its attempts. */
const DeliveryDetail = Schema.Struct({
  delivery: Schema.Struct({
    id: Schema.String,
    destination: Schema.String,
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

/** `dh routing --json`: only what this journey looks at. */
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

/** Every attempt's number, first to last: 1 to `attemptsUntilFailed`. */
const everyAttempt = Array.from(
  { length: attemptsUntilFailed },
  (_, index) => index + 1,
);

journey(
  "one webhook to four failing apps (500, slower than its timeout, dropping the connection, not there) is tried at each until the schedule runs out, every attempt saying why",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const environment = yield* Names.environment;
    const dh = yield* Dh.make({ local: open, environment });

    const down = yield* Names.receiver("down");
    yield* acme.script(down, { status: 500, body: "database is down" });
    // Answers after three seconds; its destination is given one.
    const slow = yield* Names.receiver("slow");
    yield* acme.script(slow, { delayMs: 3_000 });
    const drops = yield* Names.receiver("drops");
    yield* acme.script(drops, { drop: true });
    const urls = {
      down: acme.hook(down),
      slow: acme.hook(slow),
      drops: acme.hook(drops),
      gone: `http://localhost:${yield* Ports.free}/hooks/nobody`,
    };
    yield* dh.write(
      "durablehooks.config.ts",
      `export default ${JSON.stringify({
        destinations: {
          down: { url: urls.down },
          slow: { url: urls.slow, timeoutSeconds: 1 },
          drops: { url: urls.drops },
          gone: { url: urls.gone },
        },
        connections: ["down", "slow", "drops", "gone"].map((destination) => ({
          source: "orders",
          destination,
        })),
      })};\n`,
    );
    expect((yield* dh.run("apply")).code).toBe(0);
    // The routing says the slow one's timeout, in words and in its JSON.
    expect((yield* dh.run("routing")).stdout).toContain(
      `-> slow (${urls.slow}, timeout 1s)`,
    );
    expect(
      (yield* dh.json(Routing, "routing")).definition.destinations["slow"],
    ).toEqual({ url: urls.slow, timeoutSeconds: 1 });

    // One webhook, and one wait: until every delivery of it has settled.
    const { deliveries } = yield* Accepted.of(
      yield* acme.emit({
        to: `${open.ingestUrl}/in/${environment}/orders`,
        json: { order: 1001 },
      }),
    );
    expect(deliveries).toHaveLength(4);
    const details = yield* eventually(
      Effect.flatMap(
        Effect.forEach(deliveries, (id) =>
          dh.json(DeliveryDetail, "deliveries", "get", id),
        ),
        (found) =>
          holds("every delivery to be settled", found, (all) =>
            all.every((d) => d.delivery.status !== "pending"),
          ),
      ),
      {
        what: "every delivery to be settled",
        within: "45 seconds",
        every: "500 millis",
      },
    );
    const of = (destination: string): DeliveryDetail => {
      const found = details.find((d) => d.delivery.destination === destination);
      if (found === undefined) throw new Error(`no delivery to ${destination}`);
      return found;
    };
    const shownOf = (destination: string) =>
      Effect.map(
        dh.run("deliveries", "get", of(destination).delivery.id),
        (shown) => {
          expect(shown.code).toBe(0);
          return shown.stdout;
        },
      );
    for (const detail of details) {
      expect({
        destination: detail.delivery.destination,
        status: detail.delivery.status,
        attempts: detail.attempts.map((attempt) => attempt.number),
      }).toEqual({
        destination: detail.delivery.destination,
        status: "failed",
        attempts: everyAttempt,
      });
    }

    // The app that answers 500: every attempt has the status and what the
    // app said, and the app saw each attempt's number.
    expect(of("down").delivery.responseStatus).toBe(500);
    for (const attempt of of("down").attempts) {
      expect(attempt.outcome).toMatchObject({ _tag: "Responded", status: 500 });
    }
    const downShown = yield* shownOf("down");
    expect(downShown).toContain("database is down");
    expect(downShown.split("\n")[0]).toMatch(
      new RegExp(
        `failed +500  down \\(.+\\)  after ${attemptsUntilFailed} attempts$`,
      ),
    );
    const toDown = yield* acme.received(down);
    expect(toDown.count).toBe(attemptsUntilFailed);
    expect(
      toDown.requests.map(
        (request) => request.headers["x-durablehooks-attempt"],
      ),
    ).toEqual(everyAttempt.map(String));

    // The slow app: each attempt timed out after its destination's second,
    // well before the app would have answered.
    expect(of("slow").delivery.responseStatus).toBeNull();
    for (const attempt of of("slow").attempts) {
      expect(attempt.outcome).toMatchObject({
        _tag: "TimedOut",
        afterMillis: 1_000,
      });
      expect(attempt.durationMillis).toBeLessThan(3_000);
    }
    expect(yield* shownOf("slow")).toContain("timed out after 1000ms");
    expect((yield* acme.received(slow)).count).toBe(attemptsUntilFailed);

    // The app that drops the connection, and the one not there: each
    // attempt unreachable, saying where it went.
    for (const destination of ["drops", "gone"] as const) {
      expect(of(destination).delivery.responseStatus).toBeNull();
      expect(
        of(destination).attempts.map((attempt) => attempt.outcome._tag),
      ).toEqual(everyAttempt.map(() => "Unreachable"));
      const shown = yield* shownOf(destination);
      expect(shown).toContain("unreachable");
      expect(shown).toContain(urls[destination]);
    }
    expect((yield* acme.received(drops)).count).toBe(attemptsUntilFailed);
  }),
  { timeout: 120_000 },
);
