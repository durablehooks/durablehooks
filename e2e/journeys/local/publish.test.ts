/** Publish through dh and inspect the signed HTTP delivery. A failed subscriber
 * can recover without running another customer's handler or its successful sibling. */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import { verifyStandardWebhooks } from "../../acme/Providers.ts";
import * as Accepted from "../../support/Accepted.ts";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import { journey } from "../../support/Journey.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

const Receipt = Schema.Struct({
  id: Schema.String,
  duplicate: Schema.Boolean,
  deliveries: Schema.Array(Schema.String),
});
const Detail = Schema.Struct({
  delivery: Schema.Struct({ status: Schema.String }),
  attempts: Schema.Array(Schema.Unknown),
});

journey(
  "publish once to matching subscribers, verify and replay only the failure",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const environment = yield* Names.environment;
    const dh = yield* Dh.make({ local: open, environment });
    const inbox = yield* Names.receiver("inbox");
    const audit = yield* Names.receiver("audit");
    const other = yield* Names.receiver("other");
    yield* acme.script(inbox, { status: 503 });
    const subscriber = (receiver: string, type = "invoice.paid") => ({
      url: acme.hook(receiver),
      retries: 0,
      events: [type],
    });
    yield* dh.write(
      "durablehooks.config.ts",
      "export default " +
        JSON.stringify({
          destinations: {
            "acme.billing": subscriber(inbox),

            "else.billing": subscriber(other),
            "acme.orders": subscriber(other, "order.created"),
          },
          connections: [],
        }),
    );
    const applied = yield* dh.run("apply");
    expect(applied.stderr).not.toContain("invalid");
    expect(applied.code).toBe(0);
    const add = [
      "subscribe",
      "acme",
      "--name",
      "audit",
      "--event",
      "invoice.paid",
    ];
    expect((yield* dh.run(...add, acme.hook(audit))).code).toBe(0);
    expect((yield* dh.run(...add, acme.hook(audit))).code).toBe(0);
    expect((yield* dh.run(...add, acme.hook(other))).code).toBe(1);
    expect((yield* dh.run("apply")).code).toBe(1);
    const args = [
      "publish",
      "invoice.paid",
      "--to",
      "acme",
      "--id",
      "inv_42",
      "-d",
    ];
    const body = '{"amount":42}';
    const publish = dh.json(Receipt, ...args, body);
    const [a, b] = yield* Effect.all([publish, publish], { concurrency: 2 });
    const [first, second] = a.duplicate ? ([b, a] as const) : ([a, b] as const);
    expect(first.duplicate).toBe(false);
    expect(first.deliveries).toHaveLength(2);
    expect(second).toEqual({ ...first, duplicate: true });
    expect((yield* dh.run(...args, "{}")).code).toBe(1);
    const forged = yield* acme.emit({
      to: open.ingestUrl + "/in/" + environment + "/@acme",
      json: { type: "invoice.paid" },
    });
    expect((yield* Accepted.of(forged)).deliveries).toEqual([]);
    const arrived = (yield* acme.received(inbox, { wait: 1, timeout: 30000 }))
      .requests[0];
    if (!arrived) return yield* Effect.die("missing delivery");
    const bytes = Buffer.from(arrived.bodyBase64, "base64");
    expect(bytes.toString()).toBe(
      '{"id":"inv_42","type":"invoice.paid","data":{"amount":42}}',
    );
    const key = yield* dh.run(
      "secrets",
      "reveal",
      "--destination",
      "acme.billing",
    );
    expect(key.code).toBe(0);
    expect(
      verifyStandardWebhooks(
        arrived.headers,
        bytes,
        key.stdout.trim(),
        Math.floor(Date.now() / 1000),
      ),
    ).toBe("ok");
    const id = arrived.headers["webhook-id"] ?? "";
    expect(first.deliveries).toContain(id);
    const until = (status: string) =>
      eventually(
        Effect.flatMap(dh.json(Detail, "deliveries", "get", id), (result) =>
          holds(status, result, (d) => d.delivery.status === status),
        ),
        { what: status, within: "30 seconds", every: "250 millis" },
      );
    expect((yield* until("failed")).attempts).toHaveLength(1);
    yield* acme.script(inbox, { status: 200 });
    expect((yield* dh.run("deliveries", "replay", id)).code).toBe(0);
    expect((yield* until("delivered")).attempts).toHaveLength(2);
    expect(
      (yield* acme.received(audit, { wait: 1, timeout: 30000 })).count,
    ).toBe(1);
    expect((yield* acme.received(other, {})).count).toBe(0);
    expect(
      (yield* dh.run("requests", "list", "--origin", "outgoing")).stdout,
    ).toContain(first.id);
  }),
);
