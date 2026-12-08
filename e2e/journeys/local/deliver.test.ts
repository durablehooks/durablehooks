/**
 * A developer on their own machine, with sign-in off, routes a source to
 * their app, and a provider's webhook reaches the app.
 *
 * The documented promise (README, "What works today"): each webhook is sent
 * once to every connected destination, byte for byte, and the attempt is
 * recorded. Destinations can tell a delivery by its
 * `x-durablehooks-delivery-id` header (docs/definition.md, "Known gaps").
 * A webhook posted to a source with no connection is stored and sent
 * nowhere (CONTRIBUTING.md, "Run it locally").
 *
 * What a destination is sent besides the body is not written down beyond
 * that header. The journey about headers holds the stack to what is plainly
 * right for a webhook relay: the sender's own headers, signatures included,
 * pass through; Durablehooks's documented headers are added; the headers of
 * the connection the webhook arrived on (`host`, `content-length`,
 * `x-forwarded-*`, `cf-*`, `x-real-ip`) are the destination's own, never
 * the sender's; and nothing of Durablehooks's internals goes along. Every
 * delivery is also signed (docs/signatures.md, "What a delivery carries"):
 * `webhook-id` (the delivery's id), `webhook-timestamp` and
 * `webhook-signature`, which a Standard Webhooks check accepts with the
 * destination's secret from `dh secrets reveal`.
 * docs/definition.md ("No telemetry exporter is wired") says a delivery
 * carries `traceparent`; these journeys treat Durablehooks's own trace
 * context reaching a customer's app as a leak, and expect it to fail.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import { verifyStandardWebhooks } from "../../acme/Providers.ts";
import * as Accepted from "../../support/Accepted.ts";
import type { Received } from "../../acme/Wire.ts";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import { gap, journey } from "../../support/Journey.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

/** What ingest answers a sender: the stored request, and its deliveries. */
/** `dh requests get --json`: the request as stored, its body in base64. */
const StoredRequest = Schema.Struct({
  id: Schema.String,
  method: Schema.String,
  path: Schema.String,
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

const DeliveryPage = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({ id: Schema.String, status: Schema.String }),
  ),
});

/** `dh requests get --json`, with the headers as they arrived. */
const ArrivedRequest = Schema.Struct({
  id: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
});

/** A fresh environment routed by a config file in the project. */
const routed = (routing: {
  readonly destinations: Readonly<Record<string, string>>;
  readonly connections: ReadonlyArray<readonly [string, string]>;
}) =>
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const environment = yield* Names.environment;
    const dh = yield* Dh.make({ local: open, environment });
    yield* dh.write(
      "durablehooks.config.ts",
      `export default ${JSON.stringify({
        destinations: Object.fromEntries(
          Object.entries(routing.destinations).map(([name, url]) => [
            name,
            { url },
          ]),
        ),
        connections: routing.connections.map(([source, destination]) => ({
          source,
          destination,
        })),
      })};\n`,
    );
    const applied = yield* dh.run("apply");
    expect(applied.code).toBe(0);
    return {
      dh,
      at: (source: string) => `${open.ingestUrl}/in/${environment}/${source}`,
    };
  });

/** Waits until every delivery has an outcome, and gives them. */
const settled = (dh: Dh.Dh, ids: ReadonlyArray<string>) =>
  Effect.forEach(ids, (id) =>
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

/** The one request a receiver gets, once it has arrived. */
const onlyArrival = (receiver: string) =>
  Effect.gen(function* () {
    const acme = yield* Acme;
    const page = yield* acme.received(receiver, { wait: 1, timeout: 30_000 });
    expect(page.count).toBe(1);
    const [request] = page.requests;
    return request as Received;
  });

/** Durablehooks's own trace context, which W3C and Zipkin propagation add. */
const tracing = ["traceparent", "tracestate", "b3"];

journey(
  "a developer routes stripe to their app, and the webhook arrives once, byte for byte",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const environment = yield* Names.environment;
    const receiver = yield* Names.receiver("app");
    const dh = yield* Dh.make({ local: open, environment });

    // The config file in the project, as README shows it, applied.
    yield* dh.write(
      "durablehooks.config.ts",
      [
        "export default {",
        `  destinations: { app: { url: ${JSON.stringify(acme.hook(receiver))} } },`,
        `  connections: [{ source: "stripe", destination: "app" }],`,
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

    // Stripe sends an event to it.
    const emitted = yield* acme.emitStripe({ to: address ?? "" });
    const accepted = yield* Accepted.of(emitted);
    expect(accepted.deliveries).toHaveLength(1);
    const [deliveryId = ""] = accepted.deliveries;

    // The app gets it once, with the same bytes, and can tell which delivery it is.
    const arrived = yield* acme.received(receiver, {
      wait: 1,
      timeout: 30_000,
    });
    expect(arrived.count).toBe(1);
    const [request] = arrived.requests;
    expect(request?.method).toBe("POST");
    expect(request?.bodyBase64).toBe(emitted.sent.bodyBase64);
    expect(request?.headers["x-durablehooks-delivery-id"]).toBe(deliveryId);

    // dh shows the request as received, and the delivery as delivered.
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

    const detail = yield* eventually(
      Effect.flatMap(
        dh.json(DeliveryDetail, "deliveries", "get", deliveryId),
        (found) =>
          holds(
            "the delivery to be settled",
            found,
            (d) => d.delivery.status !== "pending",
          ),
      ),
      {
        what: "the delivery to be settled",
        within: "30 seconds",
        every: "250 millis",
      },
    );
    expect(detail.delivery).toMatchObject({
      id: deliveryId,
      requestId: accepted.id,
      destination: "app",
      status: "delivered",
      responseStatus: 200,
    });
    expect(detail.attempts).toHaveLength(1);
    expect(detail.attempts[0]?.outcome).toMatchObject({
      _tag: "Responded",
      status: 200,
    });

    const listed = yield* dh.json(DeliveryPage, "deliveries", "list");
    expect(listed.items.map(({ id, status }) => ({ id, status }))).toEqual([
      { id: deliveryId, status: "delivered" },
    ]);

    // Still once, now that it is settled.
    expect((yield* acme.received(receiver)).count).toBe(1);
  }),
  { timeout: 120_000 },
);

journey(
  "one source routed to two destinations is delivered to each, once",
  Effect.gen(function* () {
    const acme = yield* Acme;
    const first = yield* Names.receiver("first");
    const second = yield* Names.receiver("second");
    const { dh, at } = yield* routed({
      destinations: { first: acme.hook(first), second: acme.hook(second) },
      connections: [
        ["orders", "first"],
        ["orders", "second"],
      ],
    });

    const emitted = yield* acme.emit({
      to: at("orders"),
      json: { fan: "out" },
    });
    const accepted = yield* Accepted.of(emitted);
    expect(accepted.deliveries).toHaveLength(2);
    expect(new Set(accepted.deliveries).size).toBe(2);

    const arrivals = [yield* onlyArrival(first), yield* onlyArrival(second)];
    for (const request of arrivals) {
      expect(request.bodyBase64).toBe(emitted.sent.bodyBase64);
    }
    expect(
      arrivals.map((r) => r.headers["x-durablehooks-delivery-id"]).sort(),
    ).toEqual([...accepted.deliveries].sort());

    const details = yield* settled(dh, accepted.deliveries);
    expect(
      details.map((d) => [d.delivery.destination, d.delivery.status]).sort(),
    ).toEqual([
      ["first", "delivered"],
      ["second", "delivered"],
    ]);
    for (const detail of details) {
      expect(detail.attempts).toHaveLength(1);
    }
    // Still once each, now that both are settled.
    expect((yield* acme.received(first)).count).toBe(1);
    expect((yield* acme.received(second)).count).toBe(1);
  }),
);

journey(
  "a webhook to a source with no connection is stored and sent nowhere",
  Effect.gen(function* () {
    const acme = yield* Acme;
    const receiver = yield* Names.receiver("app");
    const { dh, at } = yield* routed({
      destinations: { app: acme.hook(receiver) },
      connections: [["stripe", "app"]],
    });

    const accepted = yield* Accepted.of(
      yield* acme.emit({ to: at("unrouted"), json: { lonely: true } }),
    );
    expect(accepted.deliveries).toEqual([]);
    const listed = yield* dh.json(
      Schema.Struct({
        items: Schema.Array(Schema.Struct({ id: Schema.String })),
      }),
      "requests",
      "list",
    );
    expect(listed.items.map((item) => item.id)).toEqual([accepted.id]);
    expect((yield* dh.json(DeliveryPage, "deliveries", "list")).items).toEqual(
      [],
    );
    const shown = yield* dh.run("deliveries", "list");
    expect(shown.stdout).toContain("No deliveries yet.");
    expect((yield* acme.received(receiver)).count).toBe(0);
  }),
);

journey(
  "a destination gets the sender's headers and Durablehooks's documented ones, with connection headers of its own",
  Effect.gen(function* () {
    const acme = yield* Acme;
    const receiver = yield* Names.receiver("app");
    const { dh, at } = yield* routed({
      destinations: { app: acme.hook(receiver) },
      connections: [["stripe", "app"]],
    });

    // As a provider behind a proxy would send it.
    const emitted = yield* acme.emit({
      to: at("stripe"),
      json: { type: "payment_intent.succeeded" },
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
    const [deliveryId = ""] = accepted.deliveries;
    const arrived = yield* onlyArrival(receiver);
    // What ingest was sent, as stored.
    const sent = yield* dh.json(ArrivedRequest, "requests", "get", accepted.id);

    const connection = (name: string) =>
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
    const expected = {
      ...Object.fromEntries(
        Object.entries(sent.headers).filter(([name]) => !connection(name)),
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
    // Trace context is the subject of the two journeys below.
    expect(
      Object.fromEntries(
        Object.entries(arrived.headers).filter(
          ([name]) => !tracing.includes(name),
        ),
      ),
    ).toEqual(expected);
    // And ours is a Standard Webhooks signature with the destination's
    // secret, made just now.
    const revealed = yield* dh.run("secrets", "reveal", "--destination", "app");
    expect(revealed.code).toBe(0);
    expect(
      verifyStandardWebhooks(
        arrived.headers,
        new Uint8Array(Buffer.from(arrived.bodyBase64, "base64")),
        revealed.stdout.trim(),
        Math.floor(Date.now() / 1000),
      ),
    ).toBe("ok");
  }),
);

journey(
  "a destination is sent none of Durablehooks's own trace context",
  Effect.gen(function* () {
    const acme = yield* Acme;
    const receiver = yield* Names.receiver("app");
    const { at } = yield* routed({
      destinations: { app: acme.hook(receiver) },
      connections: [["stripe", "app"]],
    });
    yield* Accepted.of(yield* acme.emitStripe({ to: at("stripe") }));
    const arrived = yield* onlyArrival(receiver);
    yield* gap(() =>
      expect(
        tracing.filter((name) => arrived.headers[name] !== undefined),
      ).toEqual([]),
    );
  }),
  {
    failing:
      "the dispatcher's own `b3` and `traceparent` reach the destination (docs/definition.md documents the traceparent)",
  },
);

journey(
  "a sender's own traceparent reaches the destination unchanged",
  Effect.gen(function* () {
    const acme = yield* Acme;
    const receiver = yield* Names.receiver("app");
    const { at } = yield* routed({
      destinations: { app: acme.hook(receiver) },
      connections: [["stripe", "app"]],
    });
    const theirs = {
      traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
      tracestate: "acme=00f067aa0ba902b7",
    };
    yield* Accepted.of(
      yield* acme.emit({
        to: at("stripe"),
        json: { traced: true },
        headers: theirs,
      }),
    );
    const arrived = yield* onlyArrival(receiver);
    yield* gap(() =>
      expect({
        traceparent: arrived.headers["traceparent"],
        tracestate: arrived.headers["tracestate"],
      }).toEqual(theirs),
    );
  }),
  {
    failing:
      "the sender's traceparent is replaced by the dispatcher's own; it is stored as sent, but not forwarded as sent",
  },
);
