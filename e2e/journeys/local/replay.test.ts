/**
 * A developer's app is down. A delivery to it waiting a long while for its
 * retry is cancelled; others fail outright; a source was connected to
 * nothing. Once the app is back, they replay what was missed.
 *
 * The documented promises: a retry is what Durablehooks does on its own; a
 * replay is asked for by hand (`dh deliveries replay --help`). A delivery is
 * one per request and destination, for good: replaying it, whatever its
 * status, is another attempt at that same delivery, never a copy, and it
 * goes where its destination points then. `dh deliveries replay <id>`
 * replays one; `--failed` replays every failed one, narrowed by
 * `--destination` and `--since`, and says how many. `dh requests replay
 * <id>` sends a request where routing sends its source now, giving it a
 * delivery for a destination it had none for, and says so when routing
 * sends it nowhere; with `--dry-run` it says where it would go and what
 * it would do there, and sends nothing. A pending delivery is cancelled with `dh deliveries
 * cancel <id>` (/docs/deliveries#cancel): it is never attempted again,
 * cancelling it again is refused, saying it is cancelled already and how
 * to send it again, and it is listed under `--status cancelled`. Each
 * command says on stderr where it acted, stdout is only the result, and a
 * refusal exits 1 with nothing on stdout.
 *
 * Proven a layer down: a cancelled delivery never attempted again, and one
 * being sent not cancelled (`test/integration/deliver.test.ts`,
 * `apps/environment/test/Cancelling.test.ts`,
 * `adapters/sqlite/test/Cancel.test.ts`); the cancel's refusal in words
 * (`apps/cli/test/Failures.test.ts`).
 *
 * The app answers the first webhook 503 with `Retry-After: 3600`, so its
 * delivery waits an hour for its retry with nobody holding it: the moment
 * to cancel it is the person's, never a race with the stack's retries.
 * Then it answers 500, and the stacks these journeys run on retry twice,
 * 20 ms apart (`DURABLEHOOKS_RETRY_SECONDS`), so those deliveries fail at
 * once.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import * as Accepted from "../../support/Accepted.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import { journey } from "../../support/Journey.ts";
import { attemptsUntilFailed, OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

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

/** A page of `dh deliveries list --json` or `dh requests list --json`. */
const Page = Schema.Struct({
  items: Schema.Array(Schema.Struct({ id: Schema.String })),
});

const configFile = (definition: unknown) =>
  `export default ${JSON.stringify(definition, null, 2)};\n`;

/** Every attempt's number, first to last. */
const numbered = (count: number) =>
  Array.from({ length: count }, (_, index) => index + 1);

journey(
  "a delivery waiting for its retry is cancelled and stays so; once the app is fixed it and the failed ones are replayed, one at a time and in bulk, each as one more attempt of the same delivery, and a webhook that went nowhere is replayed once its source is connected",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const environment = yield* Names.environment;
    const receiver = yield* Names.receiver("app");
    const dh = yield* Dh.make({ local: open, environment });
    const destinations = { app: { url: acme.hook(receiver) } };
    yield* dh.write(
      "durablehooks.config.ts",
      configFile({
        destinations,
        connections: [{ source: "orders", destination: "app" }],
      }),
    );
    expect((yield* dh.run("apply")).code).toBe(0);

    const send = (source: string) =>
      Effect.flatMap(
        acme.emit({
          to: `${open.ingestUrl}/in/${environment}/${source}`,
          json: { source },
        }),
        Accepted.of,
      );
    const get = (id: string) =>
      dh.json(DeliveryDetail, "deliveries", "get", id);
    /** Waits until `dh deliveries get` shows the delivery as `check` wants. */
    const until = (
      id: string,
      what: string,
      check: (detail: typeof DeliveryDetail.Type) => boolean,
    ) =>
      eventually(
        Effect.flatMap(get(id), (found) => holds(what, found, check)),
        { what, within: "45 seconds", every: "500 millis" },
      );
    const untilStatus = (id: string, status: string) =>
      until(id, `${id} to be ${status}`, (d) => d.delivery.status === status);
    /** What the app was sent of one delivery, once `total` have arrived. */
    const arrivalsOf = (id: string, total: number) =>
      Effect.map(
        acme.received(receiver, { wait: total, timeout: 30_000 }),
        (page) =>
          page.requests.filter(
            (request) => request.headers["x-durablehooks-delivery-id"] === id,
          ),
      );
    let arrived = 0;

    // 1. The app is down for the day: the first delivery's attempt answered,
    // and it waits an hour for the next. It is cancelled.
    yield* acme.script(receiver, {
      status: 503,
      body: "down for the day",
      headers: { "retry-after": "3600" },
    });
    const [waiting = ""] = (yield* send("orders")).deliveries;
    yield* until(
      waiting,
      "the delivery to be waiting for its retry",
      (d) => d.delivery.status === "pending" && d.attempts.length === 1,
    );
    arrived += 1;
    const cancelled = yield* dh.run("deliveries", "cancel", waiting);
    expect(cancelled.code).toBe(0);
    expect(cancelled.stdout).toContain(waiting);
    expect(cancelled.stdout).toContain("cancelled");
    expect(cancelled.stderr).toContain("→ ");
    // Again: refused, saying what it is and how to send it again.
    const again = yield* dh.run("deliveries", "cancel", waiting);
    expect(again.code).toBe(1);
    expect(again.stderr).toContain(`${waiting} is cancelled already`);
    expect(again.stderr).toContain(`dh deliveries replay ${waiting}`);
    expect(again.stdout).toBe("");
    // It stays cancelled: listed as such, and sent nothing more.
    const listed = yield* dh.json(
      Page,
      "deliveries",
      "list",
      "--status",
      "cancelled",
    );
    expect(listed.items.map((item) => item.id)).toEqual([waiting]);
    const still = yield* get(waiting);
    expect(still.delivery.status).toBe("cancelled");
    expect(still.attempts).toHaveLength(1);

    // 2. Down outright: two more deliveries fail.
    yield* acme.script(receiver, { status: 500, body: "deploy in progress" });
    const [first = ""] = (yield* send("orders")).deliveries;
    const [second = ""] = (yield* send("orders")).deliveries;
    expect((yield* untilStatus(first, "failed")).attempts).toHaveLength(
      attemptsUntilFailed,
    );
    yield* untilStatus(second, "failed");
    arrived += 2 * attemptsUntilFailed;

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

    // 3. The app is fixed. The cancelled delivery, replayed by its id, is
    // sent after all: one more attempt of the same delivery.
    yield* acme.script(receiver, { status: 200 });
    const replayed = yield* dh.run("deliveries", "replay", waiting);
    expect(replayed.code).toBe(0);
    expect(replayed.stdout).toContain(waiting);
    expect(replayed.stdout).toContain("pending");
    expect(replayed.stdout).toContain("app");
    // Where it acted is on stderr, so stdout is only the result.
    expect(replayed.stderr).toContain("→ ");
    expect(replayed.stderr).not.toContain(waiting);
    const delivered = yield* untilStatus(waiting, "delivered");
    expect(delivered.attempts.map((attempt) => attempt.number)).toEqual(
      numbered(2),
    );
    expect(delivered.attempts.at(-1)?.outcome).toMatchObject({
      _tag: "Responded",
      status: 200,
    });
    arrived += 1;
    const toWaiting = yield* arrivalsOf(waiting, arrived);
    expect(toWaiting.map((r) => r.headers["x-durablehooks-attempt"])).toEqual([
      "1",
      "2",
    ]);

    // Replaying a delivered one is another attempt too; --json is the
    // delivery as the API encodes it.
    const twice = yield* dh.json(Delivery, "deliveries", "replay", waiting);
    expect(twice).toMatchObject({
      id: waiting,
      status: "pending",
      destination: "app",
    });
    yield* until(
      waiting,
      "the third attempt to be delivered",
      (d) => d.delivery.status === "delivered" && d.attempts.length === 3,
    );
    arrived += 1;
    expect(yield* arrivalsOf(waiting, arrived)).toHaveLength(3);

    // 4. Every failed one to the app since an hour ago, in one go: each
    // one more attempt of itself.
    const bulk = yield* dh.run(
      "deliveries",
      "replay",
      "--failed",
      "--destination",
      "app",
      "--since",
      "1h",
    );
    expect(bulk.code).toBe(0);
    expect(bulk.stdout.trim()).toBe("Replayed 2 failed deliveries");
    expect(bulk.stderr).toContain("→ ");
    for (const id of [first, second]) {
      expect(
        (yield* untilStatus(id, "delivered")).attempts.map((a) => a.number),
      ).toEqual(numbered(attemptsUntilFailed + 1));
    }
    arrived += 2;
    expect(yield* arrivalsOf(first, arrived)).toHaveLength(
      attemptsUntilFailed + 1,
    );
    const none = yield* dh.run("deliveries", "replay", "--failed");
    expect(none.stdout.trim()).toBe("No failed deliveries to replay.");

    // 5. A webhook to a source routing sends nowhere: replaying it says
    // so, until the config file connects it.
    const unrouted = yield* send("shipments");
    expect(unrouted.deliveries).toEqual([]);
    const nowhere = yield* dh.run("requests", "replay", unrouted.id);
    expect(nowhere.code).toBe(0);
    expect(nowhere.stdout).toContain(
      "Nothing replayed: the request's source is not routed.",
    );
    yield* dh.write(
      "durablehooks.config.ts",
      configFile({
        destinations,
        connections: [
          { source: "orders", destination: "app" },
          { source: "shipments", destination: "app" },
        ],
      }),
    );
    expect((yield* dh.run("apply")).code).toBe(0);
    // Asked first with --dry-run: where it would go now and what it would
    // do there, and nothing is sent.
    const planned = yield* dh.run(
      "requests",
      "replay",
      unrouted.id,
      "--dry-run",
    );
    expect(planned.code, planned.stderr).toBe(0);
    expect(planned.stdout).toContain("Would replay to 1 destination now:");
    expect(planned.stdout).toMatch(/app\s+.+\s+first delivery/);
    expect(planned.stdout).toContain("Nothing was sent.");
    expect(
      (yield* dh.json(Page, "requests", "list", "--deliveries", "none")).items,
    ).toHaveLength(1);
    const given = yield* dh.run("requests", "replay", unrouted.id);
    expect(given.code).toBe(0);
    expect(given.stdout).toContain("app");
    expect(given.stderr).toContain("→ ");
    const [created = ""] = /dlv_\w+/.exec(given.stdout) ?? [];
    yield* untilStatus(created, "delivered");
    arrived += 1;
    const toCreated = yield* arrivalsOf(created, arrived);
    expect(toCreated).toHaveLength(1);
    expect(toCreated[0]?.headers["x-durablehooks-request-id"]).toBe(
      unrouted.id,
    );
    // It is no longer among the requests sent nowhere.
    expect(
      (yield* dh.json(Page, "requests", "list", "--deliveries", "none")).items,
    ).toEqual([]);
    // Acceptance leaves a failed delivery's previous answer intact.
    // Read the new outcome separately and check the receiver itself.
    yield* acme.script(receiver, { status: 500 });
    const [broken = ""] = (yield* send("orders")).deliveries;
    yield* untilStatus(broken, "failed");
    arrived += attemptsUntilFailed;
    yield* acme.script(receiver, { status: 200 });
    const accepted = yield* dh.run("deliveries", "replay", broken, "--json");
    expect(accepted.code, accepted.stderr).toBe(0);
    expect(JSON.parse(accepted.stdout)).toMatchObject({
      id: broken,
      status: "pending",
      attemptCount: attemptsUntilFailed,
      responseStatus: 500,
    });
    const recovered = yield* untilStatus(broken, "delivered");
    expect(recovered.attempts).toHaveLength(attemptsUntilFailed + 1);
    expect(recovered.attempts.at(-1)?.outcome).toMatchObject({
      _tag: "Responded",
      status: 200,
    });
    arrived++;
    expect(yield* arrivalsOf(broken, arrived)).toHaveLength(
      attemptsUntilFailed + 1,
    );
    // And nothing was sent but what was asked for.
    expect((yield* acme.received(receiver)).count).toBe(arrived);
  }),
  { timeout: 120_000 },
);
