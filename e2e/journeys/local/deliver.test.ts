/**
 * A developer on their own machine, with sign-in off, routes a source to
 * their app and to a second destination, and a provider's webhook reaches
 * each.
 *
 * The documented promise (README, "What works today"): each webhook is sent
 * once to every connected destination, byte for byte, and the attempt is
 * recorded. Destinations can tell a delivery by its
 * `x-durablehooks-delivery-id` header (docs/definition.md, "Known gaps").
 * A webhook posted to a source with no connection is stored and sent
 * nowhere (CONTRIBUTING.md, "Run it locally").
 *
 * What a destination is sent besides the body is not written down beyond
 * that header. The journey holds the stack to what is plainly right for a
 * webhook relay: the sender's own headers, signatures included, pass
 * through; Durablehooks's documented headers are added; the headers of
 * the connection the webhook arrived on (`host`, `content-length`,
 * `x-forwarded-*`, `cf-*`, `x-real-ip`) are the destination's own, never
 * the sender's; and nothing of Durablehooks's internals goes along. Every
 * delivery is also signed (docs/signatures.md, "What a delivery carries"):
 * `webhook-id` (the delivery's id), `webhook-timestamp` and
 * `webhook-signature`, which a Standard Webhooks check accepts with that
 * destination's secret from `dh secrets reveal`.
 *
 * Trace context is left out of the comparison: that none of ours reaches a
 * destination, and that a sender's own `traceparent` does, are expected
 * failures in `test/integration/deliver.test.ts`.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import { verifyStandardWebhooks } from "../../acme/Providers.ts";
import * as Accepted from "../../support/Accepted.ts";
import type { Received } from "../../acme/Wire.ts";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import { journey } from "../../support/Journey.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

/** `dh requests get --json`: the request as stored, its body in base64. */
const StoredRequest = Schema.Struct({
  id: Schema.String,
  method: Schema.String,
  path: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
  body: Schema.String,
});

/** `dh deliveries get --json`: a delivery and its attempts. */
const DeliveryDetail = Schema.Struct({
  delivery: Schema.Struct({
    id: Schema.String,
    requestId: Schema.String,
    destination: Schema.String,
    status: Schema.String,
    responseStatus: Schema.NullOr(Schema.Number),
  }),
  attempts: Schema.Array(
    Schema.Struct({
      number: Schema.Number,
      outcome: Schema.Struct({
        _tag: Schema.String,
        status: Schema.optionalKey(Schema.Number),
      }),
    }),
  ),
});

const Page = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      status: Schema.optionalKey(Schema.String),
    }),
  ),
});

/** Durablehooks's own trace context, which W3C and Zipkin propagation add. */
const tracing = ["traceparent", "tracestate", "b3"];

/** Headers of the connection a request arrived on: each hop's own. */
const ofTheConnection = (name: string) =>
  [
    "host",
    "content-length",
    "connection",
    "keep-alive",
    "transfer-encoding",
    "accept-encoding",
    "x-real-ip",
  ].includes(name) ||
  name.startsWith("x-forwarded-") ||
  name.startsWith("cf-");

journey(
  "a developer routes stripe to two destinations: the webhook arrives at each once, byte for byte, with the sender's headers, ours and our signature; a source with no connection is sent nowhere",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const environment = yield* Names.environment;
    const app = yield* Names.receiver("app");
    const billing = yield* Names.receiver("billing");
    const receivers = { app, billing };
    const dh = yield* Dh.make({ local: open, environment });

    // The config file in the project, as README shows it, applied.
    yield* dh.write(
      "durablehooks.config.ts",
      [
        "export default {",
        "  destinations: {",
        `    app: { url: ${JSON.stringify(acme.hook(app))} },`,
        `    billing: { url: ${JSON.stringify(acme.hook(billing))} },`,
        "  },",
        "  connections: [",
        `    { source: "stripe", destination: "app" },`,
        `    { source: "stripe", destination: "billing" },`,
        "  ],",
        "};",
        "",
      ].join("\n"),
    );
    const applied = yield* dh.run("apply");
    expect(applied.code).toBe(0);
    expect(applied.stderr).toContain(`at ${open.apiUrl}\n`);
    // `dh apply` prints the address to send to.
    const address = /(http:\/\/\S+\/in\/\S+\/stripe)/.exec(applied.stdout)?.[1];
    expect(address).toBe(`${open.ingestUrl}/in/${environment}/stripe`);

    // Stripe sends an event to it, as a provider behind a proxy would.
    const emitted = yield* acme.emit({
      to: address ?? "",
      json: { type: "payment_intent.succeeded", amount: 2000 },
      headers: {
        "stripe-signature":
          "t=1795800000,v1=5257a869e7ecebeda32affa62cdca3fa51cad7e77a0e56ff536d0ce8e108d8bd",
        "x-request-tag": "kept",
        "x-forwarded-for": "198.51.100.7",
        "x-forwarded-proto": "https",
        "x-forwarded-host": "hooks.example.com",
        "x-real-ip": "198.51.100.7",
        "cf-connecting-ip": "198.51.100.7",
        "cf-ray": "8f00000000000000-LHR",
      },
    });
    const accepted = yield* Accepted.of(emitted);
    expect(accepted.deliveries).toHaveLength(2);
    expect(new Set(accepted.deliveries).size).toBe(2);

    // dh shows the request as received, every header as it was sent.
    const stored = yield* dh.json(
      StoredRequest,
      "requests",
      "get",
      accepted.id,
    );
    expect(stored).toMatchObject({
      id: accepted.id,
      method: "POST",
      path: "/stripe",
    });
    expect(stored.body).toBe(emitted.sent.bodyBase64);

    // Each destination gets it once, with the same bytes, and the headers
    // a relay should send: the sender's own, but for the connection's;
    // ours; and our signature, which verifies with that destination's
    // secret.
    const arrivals: Array<Received> = [];
    for (const [destination, receiver] of Object.entries(receivers)) {
      const page = yield* acme.received(receiver, { wait: 1, timeout: 30_000 });
      expect({ destination, count: page.count }).toEqual({
        destination,
        count: 1,
      });
      const arrived = page.requests[0] as Received;
      arrivals.push(arrived);
      expect(arrived.method).toBe("POST");
      expect(arrived.bodyBase64).toBe(emitted.sent.bodyBase64);
      const deliveryId = arrived.headers["x-durablehooks-delivery-id"] ?? "";
      expect(accepted.deliveries).toContain(deliveryId);

      const expected = {
        ...Object.fromEntries(
          Object.entries(stored.headers).filter(
            ([name]) => !ofTheConnection(name),
          ),
        ),
        host: new URL(acme.url).host,
        "content-length": String(
          Buffer.from(emitted.sent.bodyBase64, "base64").byteLength,
        ),
        "x-durablehooks-delivery-id": deliveryId,
        "x-durablehooks-request-id": accepted.id,
        "x-durablehooks-attempt": "1",
        // Ours, made as it was sent: its time and signature are checked below.
        "webhook-id": deliveryId,
        "webhook-timestamp": arrived.headers["webhook-timestamp"] ?? "",
        "webhook-signature": arrived.headers["webhook-signature"] ?? "",
      };
      // The sender's own headers that matter are among them, unchanged.
      expect(expected).toMatchObject({
        "content-type": "application/json",
        "stripe-signature": emitted.sent.headers["stripe-signature"] ?? "",
        "x-request-tag": "kept",
      });
      expect(
        Object.fromEntries(
          Object.entries(arrived.headers).filter(
            ([name]) => !tracing.includes(name),
          ),
        ),
      ).toEqual(expected);
      const revealed = yield* dh.run(
        "secrets",
        "reveal",
        "--destination",
        destination,
      );
      expect(revealed.code).toBe(0);
      expect(
        verifyStandardWebhooks(
          arrived.headers,
          new Uint8Array(Buffer.from(arrived.bodyBase64, "base64")),
          revealed.stdout.trim(),
          Math.floor(Date.now() / 1000),
        ),
      ).toBe("ok");
    }
    expect(
      arrivals.map((r) => r.headers["x-durablehooks-delivery-id"]).sort(),
    ).toEqual([...accepted.deliveries].sort());

    // dh shows each delivery delivered, in one attempt the app answered 200.
    const details = yield* Effect.forEach(accepted.deliveries, (id) =>
      eventually(
        Effect.flatMap(
          dh.json(DeliveryDetail, "deliveries", "get", id),
          (found) =>
            holds(
              `delivery ${id} to be settled`,
              found,
              (d) => d.delivery.status !== "pending",
            ),
        ),
        {
          what: `delivery ${id} to be settled`,
          within: "30 seconds",
          every: "250 millis",
        },
      ),
    );
    expect(
      details.map((d) => [d.delivery.destination, d.delivery.status]).sort(),
    ).toEqual([
      ["app", "delivered"],
      ["billing", "delivered"],
    ]);
    for (const detail of details) {
      expect(detail.delivery).toMatchObject({
        requestId: accepted.id,
        responseStatus: 200,
      });
      expect(detail.attempts).toHaveLength(1);
      expect(detail.attempts[0]?.outcome).toMatchObject({
        _tag: "Responded",
        status: 200,
      });
    }
    const listed = yield* dh.json(Page, "deliveries", "list");
    expect(listed.items.map(({ id, status }) => [id, status]).sort()).toEqual(
      accepted.deliveries.map((id) => [id, "delivered"]).sort(),
    );

    // A webhook to a source with no connection: stored, and sent nowhere.
    const unrouted = yield* Accepted.of(
      yield* acme.emit({
        to: `${open.ingestUrl}/in/${environment}/unrouted`,
        json: { lonely: true },
      }),
    );
    expect(unrouted.deliveries).toEqual([]);
    expect(
      (yield* dh.json(Page, "requests", "list")).items.map((item) => item.id),
    ).toEqual([unrouted.id, accepted.id]);
    expect((yield* dh.json(Page, "deliveries", "list")).items).toHaveLength(2);

    // Still once each, now that everything is settled.
    expect((yield* acme.received(app)).count).toBe(1);
    expect((yield* acme.received(billing)).count).toBe(1);
  }),
  { timeout: 120_000 },
);
