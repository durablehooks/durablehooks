/**
 * A provider sends a burst: fifty webhooks, ten at a time.
 *
 * The documented promise (README, "What works today"): the ingest endpoint
 * stores every webhook, and each is sent once to every connected
 * destination. A sender that gets a 200 can rely on the webhook being kept
 * (docs/definition.md, "Response to senders": acknowledge, then forward).
 * Delivery is at least once (docs/definition.md, "Known gaps"), but nothing
 * here gives a reason for a repeat, so each arrives exactly once, each with
 * its own `x-durablehooks-delivery-id`, and every delivery settles.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import { journey } from "../../support/Journey.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

const Accepted = Schema.fromJsonString(
  Schema.Struct({ id: Schema.String, deliveries: Schema.Array(Schema.String) }),
);

const Page = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      status: Schema.optionalKey(Schema.String),
    }),
  ),
  next: Schema.NullOr(Schema.String),
});

const count = 50;

journey(
  "a burst of 50 webhooks, 10 at a time, is stored and delivered once each",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const environment = yield* Names.environment;
    const receiver = yield* Names.receiver("burst");
    const dh = yield* Dh.make({ local: open, environment });
    yield* dh.write(
      "durablehooks.config.ts",
      `export default ${JSON.stringify({
        destinations: { app: { url: acme.hook(receiver) } },
        connections: [{ source: "stripe", destination: "app" }],
      })};\n`,
    );
    expect((yield* dh.run("apply")).code).toBe(0);

    const emitted = yield* acme.emitStripe({
      to: `${open.ingestUrl}/in/${environment}/stripe`,
      count,
      concurrency: 10,
    });
    expect(
      emitted.answers.map((answer) => "status" in answer && answer.status),
    ).toEqual(Array.from({ length: count }, () => 200));
    const accepted = yield* Effect.forEach(emitted.answers, (answer) =>
      Schema.decodeUnknownEffect(Accepted)("body" in answer ? answer.body : ""),
    );
    const requestIds = accepted.map((one) => one.id);
    const deliveryIds = accepted.flatMap((one) => one.deliveries);
    expect(new Set(requestIds).size).toBe(count);
    expect(new Set(deliveryIds).size).toBe(count);

    // Every one arrives, each delivery exactly once.
    const arrived = yield* acme.received(receiver, {
      wait: count,
      timeout: 60_000,
    });
    expect(arrived.count).toBe(count);
    expect(
      arrived.requests
        .map((r) => r.headers["x-durablehooks-delivery-id"])
        .sort(),
    ).toEqual([...deliveryIds].sort());

    const requests = yield* dh.json(Page, "requests", "list", "--limit", "100");
    expect(requests.items.map((item) => item.id).sort()).toEqual(
      [...requestIds].sort(),
    );
    const deliveries = yield* eventually(
      Effect.flatMap(
        dh.json(Page, "deliveries", "list", "--limit", "100"),
        (page) =>
          holds("every delivery to be settled", page, (p) =>
            p.items.every((item) => item.status !== "pending"),
          ),
      ),
      {
        what: "every delivery to be settled",
        within: "30 seconds",
        every: "500 millis",
      },
    );
    expect(deliveries.items.map((item) => item.id).sort()).toEqual(
      [...deliveryIds].sort(),
    );
    expect(new Set(deliveries.items.map((item) => item.status))).toEqual(
      new Set(["delivered"]),
    );
    // Still once each, now that all are settled.
    expect((yield* acme.received(receiver)).count).toBe(count);
  }),
  { timeout: 150_000 },
);
