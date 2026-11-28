/**
 * A developer's app was down, and is fixed; or a source was connected to
 * nothing, and now is. They replay what was missed.
 *
 * The documented promise: a retry is what Durablehooks does on its own; a
 * replay is asked for by hand (`dh deliveries replay --help`). A delivery is
 * one per request and destination, for good: replaying it, whatever its
 * status, is another attempt at that same delivery, never a copy, and it
 * goes where its destination points then. `dh deliveries replay <id>`
 * replays one; `--failed` replays every failed one, narrowed by
 * `--destination` and `--since`, and says how many. `dh requests replay
 * <id>` sends a request where routing sends its source now, giving it a
 * delivery for a destination it had none for, and says so when routing
 * sends it nowhere. Each says on stderr where it acted, and stdout is only
 * the result.
 *
 * The stacks these journeys run on retry twice, a second apart
 * (`DURABLEHOOKS_RETRY_SECONDS`), so an app that is down fails a delivery
 * in seconds.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import { journey } from "../../support/Journey.ts";
import { attemptsUntilFailed, OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

const Accepted = Schema.fromJsonString(
  Schema.Struct({ id: Schema.String, deliveries: Schema.Array(Schema.String) }),
);

/** `dh deliveries get --json`: a delivery and its attempts. */
const DeliveryDetail = Schema.Struct({
  delivery: Schema.Struct({
    id: Schema.String,
    status: Schema.String,
    destination: Schema.String,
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

/** `dh deliveries replay <id> --json`: the delivery as it now is. */
const Delivery = Schema.Struct({
  id: Schema.String,
  status: Schema.String,
  destination: Schema.String,
});

const configFile = (definition: unknown) =>
  `export default ${JSON.stringify(definition, null, 2)};\n`;

/**
 * An environment, a receiver of Acme's that answers 500 until it is
 * scripted otherwise, and a `dh` whose routing sends `orders` to it.
 */
const setUp = Effect.gen(function* () {
  const open = yield* OpenStack;
  const acme = yield* Acme;
  const environment = yield* Names.environment;
  const receiver = yield* Names.receiver("app");
  yield* acme.script(receiver, { status: 500, body: "deploy in progress" });
  const dh = yield* Dh.make({ local: open, environment });
  yield* dh.write(
    "durablehooks.config.ts",
    configFile({
      destinations: { app: { url: acme.hook(receiver) } },
      connections: [{ source: "orders", destination: "app" }],
    }),
  );
  expect((yield* dh.run("apply")).code).toBe(0);

  const send = (source: string) =>
    Effect.gen(function* () {
      const emitted = yield* acme.emit({
        to: `${open.ingestUrl}/in/${environment}/${source}`,
        json: { source },
      });
      const [answer] = emitted.answers;
      expect(answer).toMatchObject({ status: 200 });
      return yield* Schema.decodeUnknownEffect(Accepted)(
        answer !== undefined && "body" in answer ? answer.body : "",
      );
    });

  /** Waits until `dh deliveries get` shows the delivery in this state. */
  const until = (id: string, status: string) =>
    eventually(
      Effect.flatMap(
        dh.json(DeliveryDetail, "deliveries", "get", id),
        (found) =>
          holds(
            `the delivery to be ${status}`,
            found,
            (d) => d.delivery.status === status,
          ),
      ),
      {
        what: `the delivery to be ${status}`,
        within: "45 seconds",
        every: "500 millis",
      },
    );

  /** The app is fixed: from now on it answers 200. */
  const fix = acme.script(receiver, { status: 200 });

  return { acme, receiver, dh, send, until, fix };
});

journey(
  "a failed delivery replayed once the app is fixed is delivered, as one more attempt of the same delivery",
  Effect.gen(function* () {
    const { acme, receiver, dh, send, until, fix } = yield* setUp;
    const { deliveries } = yield* send("orders");
    const [id = ""] = deliveries;
    const failed = yield* until(id, "failed");
    expect(failed.attempts).toHaveLength(attemptsUntilFailed);

    yield* fix;
    const replayed = yield* dh.run("deliveries", "replay", id);
    expect(replayed.code).toBe(0);
    expect(replayed.stdout).toContain(id);
    expect(replayed.stdout).toContain("pending");
    expect(replayed.stdout).toContain("app");
    // Where it acted is on stderr, so stdout is only the result.
    expect(replayed.stderr).toContain("In ");
    expect(replayed.stderr).not.toContain(id);

    const delivered = yield* until(id, "delivered");
    expect(delivered.attempts.map((attempt) => attempt.number)).toEqual(
      Array.from({ length: attemptsUntilFailed + 1 }, (_, index) => index + 1),
    );
    expect(delivered.attempts.at(-1)?.outcome).toMatchObject({
      _tag: "Responded",
      status: 200,
    });
    const page = yield* acme.received(receiver);
    expect(page.count).toBe(attemptsUntilFailed + 1);
    // The same delivery every time: a destination tells a replay by this.
    expect(
      new Set(
        page.requests.map(
          (request) => request.headers["x-durablehooks-delivery-id"],
        ),
      ),
    ).toEqual(new Set([id]));
    expect(page.requests.at(-1)?.headers["x-durablehooks-attempt"]).toBe(
      String(attemptsUntilFailed + 1),
    );

    // Replaying a delivered one is another attempt too; --json is the
    // delivery as the API encodes it.
    const again = yield* dh.json(Delivery, "deliveries", "replay", id);
    expect(again).toMatchObject({ id, status: "pending", destination: "app" });
    yield* until(id, "delivered");
    expect(
      (yield* acme.received(receiver, {
        wait: attemptsUntilFailed + 2,
        timeout: 30_000,
      })).count,
    ).toBe(attemptsUntilFailed + 2);
  }),
  { concurrent: true },
);

journey(
  "dh deliveries replay --failed replays every failed delivery, says how many, and leaves the rest",
  Effect.gen(function* () {
    const { dh, send, until, fix } = yield* setUp;
    const first = (yield* send("orders")).deliveries[0] ?? "";
    const second = (yield* send("orders")).deliveries[0] ?? "";
    yield* until(first, "failed");
    yield* until(second, "failed");

    // Neither a delivery nor --failed: refused, saying what to give.
    const neither = yield* dh.run("deliveries", "replay");
    expect(neither.code).toBe(1);
    expect(neither.stderr).toContain("--failed");
    expect(neither.stdout).toBe("");

    // Narrowed to a destination that has none failed: nothing to do.
    const elsewhere = yield* dh.run(
      "deliveries",
      "replay",
      "--failed",
      "--destination",
      "billing",
    );
    expect(elsewhere.code).toBe(0);
    expect(elsewhere.stdout.trim()).toBe("No failed deliveries to replay.");

    yield* fix;
    const replayed = yield* dh.run(
      "deliveries",
      "replay",
      "--failed",
      "--destination",
      "app",
      "--since",
      "1h",
    );
    expect(replayed.code).toBe(0);
    expect(replayed.stdout.trim()).toBe("Replayed 2 failed deliveries.");
    expect(replayed.stderr).toContain("In ");
    yield* until(first, "delivered");
    yield* until(second, "delivered");

    const none = yield* dh.run("deliveries", "replay", "--failed");
    expect(none.stdout.trim()).toBe("No failed deliveries to replay.");
  }),
  { concurrent: true },
);

journey(
  "a webhook that went nowhere is delivered by dh requests replay, once dh apply connects its source",
  Effect.gen(function* () {
    const { acme, receiver, dh, send, until, fix } = yield* setUp;
    yield* fix;
    const sent = yield* send("shipments");
    expect(sent.deliveries).toEqual([]);

    const nowhere = yield* dh.run("requests", "replay", sent.id);
    expect(nowhere.code).toBe(0);
    expect(nowhere.stdout).toContain(
      "routing sends this request's source nowhere",
    );

    yield* dh.write(
      "durablehooks.config.ts",
      configFile({
        destinations: { app: { url: acme.hook(receiver) } },
        connections: [
          { source: "orders", destination: "app" },
          { source: "shipments", destination: "app" },
        ],
      }),
    );
    expect((yield* dh.run("apply")).code).toBe(0);
    const replayed = yield* dh.run("requests", "replay", sent.id);
    expect(replayed.code).toBe(0);
    expect(replayed.stdout).toContain("app");
    expect(replayed.stderr).toContain("In ");
    const [created = ""] = /dlv_\w+/.exec(replayed.stdout) ?? [];

    yield* until(created, "delivered");
    const page = yield* acme.received(receiver, { wait: 1, timeout: 30_000 });
    expect(page.count).toBe(1);
    expect(page.requests[0]?.headers["x-durablehooks-request-id"]).toBe(
      sent.id,
    );
    // It is no longer among the requests sent nowhere.
    const unrouted = yield* dh.json(
      Schema.Struct({
        items: Schema.Array(Schema.Struct({ id: Schema.String })),
      }),
      "requests",
      "list",
      "--deliveries",
      "none",
    );
    expect(unrouted.items).toEqual([]);
  }),
  { concurrent: true },
);
