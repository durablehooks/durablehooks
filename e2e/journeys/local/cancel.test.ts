/**
 * A developer's app is down for the day, and a webhook's delivery to it is
 * retrying. They cancel it, see it stay cancelled, and replay it once the
 * app is back.
 *
 * The documented promise (/docs/deliveries#cancel): a pending delivery is
 * cancelled with `dh deliveries cancel <id>`, which says on stderr where it
 * acted and on stdout the delivery, now `cancelled`. It is never attempted
 * again; cancelling it again is refused, saying it is cancelled already and
 * how to send it again; it is listed under `--status cancelled`; and a
 * replay sends it after all, as one more attempt of the same delivery.
 *
 * The app answers its first attempt 503 with `Retry-After: 3600`, so the
 * delivery waits an hour for its retry with nobody holding it: the moment
 * to cancel it is the person's, never a race with the stack's retries.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import { Acme } from "../../support/Acme.ts";
import * as Accepted from "../../support/Accepted.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import { journey } from "../../support/Journey.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

/** `dh deliveries get --json`: a delivery and its attempts. */
const DeliveryDetail = Schema.Struct({
  delivery: Schema.Struct({
    id: Schema.String,
    status: Schema.String,
    attemptCount: Schema.Number,
  }),
  attempts: Schema.Array(Schema.Struct({ number: Schema.Number })),
});

/** `dh deliveries cancel <id> --json`: the delivery as it now is. */
const Delivery = Schema.Struct({ id: Schema.String, status: Schema.String });

/** `dh deliveries list --json`: a page of deliveries. */
const Page = Schema.Struct({
  items: Schema.Array(Schema.Struct({ id: Schema.String })),
});

const configFile = (definition: unknown) =>
  `export default ${JSON.stringify(definition, null, 2)};\n`;

journey(
  "a retrying delivery cancelled with dh stays cancelled, and is delivered once replayed",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const environment = yield* Names.environment;
    const receiver = yield* Names.receiver("app");
    yield* acme.script(receiver, {
      status: 503,
      body: "down for the day",
      headers: { "retry-after": "3600" },
    });
    const dh = yield* Dh.make({ local: open, environment });
    yield* dh.write(
      "durablehooks.config.ts",
      configFile({
        destinations: { app: { url: acme.hook(receiver) } },
        connections: [{ source: "orders", destination: "app" }],
      }),
    );
    expect((yield* dh.run("apply")).code).toBe(0);

    const emitted = yield* acme.emit({
      to: `${open.ingestUrl}/in/${environment}/orders`,
      json: { order: 1 },
    });
    const [id = ""] = (yield* Accepted.of(emitted)).deliveries;
    const get = dh.json(DeliveryDetail, "deliveries", "get", id);

    // Its first attempt answered, and it waits an hour for the next.
    yield* eventually(
      Effect.flatMap(get, (found) =>
        holds(
          "the delivery to be retrying",
          found,
          (d) => d.delivery.status === "pending" && d.attempts.length === 1,
        ),
      ),
      { what: "the delivery to be retrying", within: "45 seconds" },
    );

    const cancelled = yield* dh.run("deliveries", "cancel", id);
    expect(cancelled.code).toBe(0);
    expect(cancelled.stdout).toContain(id);
    expect(cancelled.stdout).toContain("cancelled");
    // Where it acted is on stderr, so stdout is only the result.
    expect(cancelled.stderr).toContain("→ ");

    // Again: refused, saying what it is and how to send it again.
    const again = yield* dh.run("deliveries", "cancel", id);
    expect(again.code).toBe(1);
    expect(again.stderr).toContain(`${id} is cancelled already`);
    expect(again.stderr).toContain(`dh deliveries replay ${id}`);
    expect(again.stdout).toBe("");

    // It stays cancelled: listed as such, and sent nothing more.
    const listed = yield* dh.json(
      Page,
      "deliveries",
      "list",
      "--status",
      "cancelled",
    );
    expect(listed.items.map((item) => item.id)).toEqual([id]);
    const after = yield* get;
    expect(after.delivery.status).toBe("cancelled");
    expect(after.attempts).toHaveLength(1);
    expect((yield* acme.received(receiver)).count).toBe(1);

    // The app is back: a replay sends it after all.
    yield* acme.script(receiver, { status: 200 });
    const replayed = yield* dh.json(Delivery, "deliveries", "replay", id);
    expect(replayed).toMatchObject({ id, status: "pending" });
    const delivered = yield* eventually(
      Effect.flatMap(get, (found) =>
        holds(
          "the delivery to be delivered",
          found,
          (d) => d.delivery.status === "delivered",
        ),
      ),
      { what: "the delivery to be delivered", within: "45 seconds" },
    );
    expect(delivered.attempts.map((attempt) => attempt.number)).toEqual([1, 2]);
    const page = yield* acme.received(receiver, { wait: 2, timeout: 30_000 });
    expect(page.count).toBe(2);
    expect(page.requests.at(-1)?.headers["x-durablehooks-delivery-id"]).toBe(
      id,
    );
  }),
  { concurrent: true },
);
