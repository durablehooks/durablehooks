/**
 * A developer's app is down, slow, or not there, and a webhook is routed to
 * it.
 *
 * The documented promise (README, "What works today"): each webhook is sent
 * once to every connected destination, and the attempt is recorded with its
 * status, timing and the start of the response. Retries are not built yet
 * (README, "Status"; docs/definition.md, milestone 4), so a failed attempt
 * is the delivery's last: it ends `failed`, with exactly one attempt that
 * says why, in words a person can act on.
 *
 * How long a destination has to answer is its `timeoutSeconds`, from 1 to
 * 30, and 30 when it does not say (README, "Against a deployed stack"). The timeout
 * journey gives its app one second, so it waits one second.
 *
 * While one delivery waits on a destination that does not answer, the
 * dispatcher takes no other batch, so deliveries to other destinations are
 * late (e2e/README.md, "What this suite found"). That is an expected
 * failure here too.
 *
 * "A failed delivery is tried again" is milestone 4. It is here as an
 * expected failure, so the gap is executable.
 */
import { expect } from "bun:test";
import { type Duration, Effect, Schema } from "effect";
import type { Behavior } from "../../acme/Wire.ts";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import { journey } from "../../support/Journey.ts";
import { OpenStack } from "../../support/LocalStack.ts";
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

journey(
  "an app that answers 500 gets one attempt, recorded with the status and what the app said",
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
    expect(detail.attempts).toHaveLength(1);
    expect(detail.attempts[0]?.outcome).toMatchObject({
      _tag: "Responded",
      status: 500,
    });
    expect(shown).toContain("failed");
    expect(shown).toContain("database is down");
    expect((yield* acme.received(receiver)).count).toBe(1);
  }),
  { concurrent: true },
);

journey(
  "an app slower than its destination's timeout gets one attempt, recorded as timed out after that timeout",
  Effect.gen(function* () {
    const acme = yield* Acme;
    // Answers after three seconds; the destination is given one.
    const { receiver, url } = yield* scripted("slow", { delayMs: 3_000 });
    const { detail, shown, dh } = yield* deliverTo(
      { url, timeoutSeconds: 1 },
      "20 seconds",
    );
    expect(detail.delivery).toMatchObject({
      status: "failed",
      responseStatus: null,
    });
    expect(detail.attempts).toHaveLength(1);
    expect(detail.attempts[0]?.outcome).toMatchObject({
      _tag: "TimedOut",
      afterMillis: 1_000,
    });
    expect(detail.attempts[0]?.durationMillis).toBeLessThan(3_000);
    expect(shown).toContain("timed out after 1000ms");
    expect((yield* acme.received(receiver)).count).toBe(1);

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
  "an app that drops the connection gets one attempt, recorded as unreachable",
  Effect.gen(function* () {
    const acme = yield* Acme;
    const { receiver, url } = yield* scripted("drops", { drop: true });
    const { detail, shown } = yield* deliverTo(url);
    expect(detail.delivery).toMatchObject({
      status: "failed",
      responseStatus: null,
    });
    expect(detail.attempts).toHaveLength(1);
    expect(detail.attempts[0]?.outcome._tag).toBe("Unreachable");
    expect(shown).toContain(`unreachable`);
    expect(shown).toContain(url);
    expect((yield* acme.received(receiver)).count).toBe(1);
  }),
  { concurrent: true },
);

journey(
  "a destination on a closed port gets one attempt, recorded as unreachable",
  Effect.gen(function* () {
    const url = `http://localhost:${yield* Ports.free}/hooks/nobody`;
    const { detail, shown } = yield* deliverTo(url);
    expect(detail.delivery).toMatchObject({
      status: "failed",
      responseStatus: null,
    });
    expect(detail.attempts).toHaveLength(1);
    expect(detail.attempts[0]?.outcome._tag).toBe("Unreachable");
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
    const open = yield* OpenStack;
    // Fails once, then answers 200.
    const { receiver, url } = yield* scripted("flaky", { failFirst: 1 });
    const environment = yield* Names.environment;
    const dh = yield* Dh.make({ local: open, environment });
    yield* dh.write(
      "durablehooks.config.ts",
      `export default ${JSON.stringify({
        destinations: { app: { url } },
        connections: [{ source: "orders", destination: "app" }],
      })};\n`,
    );
    expect((yield* dh.run("apply")).code).toBe(0);
    const emitted = yield* acme.emit({
      to: `${open.ingestUrl}/in/${environment}/orders`,
      json: { order: 1002 },
    });
    const [answer] = emitted.answers;
    const { deliveries } = yield* Schema.decodeUnknownEffect(Accepted)(
      answer !== undefined && "body" in answer ? answer.body : "",
    );
    const Scheduled = Schema.Struct({
      delivery: Schema.Struct({
        status: Schema.String,
        dueAt: Schema.NullOr(Schema.String),
      }),
      attempts: Schema.Array(Schema.Unknown),
    });
    const afterFirst = yield* eventually(
      Effect.flatMap(
        dh.json(Scheduled, "deliveries", "get", deliveries[0] ?? ""),
        (found) =>
          holds("the first attempt", found, (d) => d.attempts.length > 0),
      ),
      { what: "the first attempt to be recorded", within: "20 seconds" },
    );
    // Still to be delivered, and when it will be tried again.
    expect(afterFirst.delivery.status).toBe("pending");
    expect(afterFirst.delivery.dueAt).not.toBeNull();
    const page = yield* acme.received(receiver, { wait: 2, timeout: 90_000 });
    expect(page.count).toBe(2);
  }),
  {
    concurrent: true,
    timeout: 120_000,
    failing:
      "no retries yet (milestone 4): after one failed attempt the delivery is `failed` with no time to try again, and the app is never sent it again",
  },
);
