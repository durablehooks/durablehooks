/**
 * Retention through the stack: an environment's object prunes requests
 * older than `DURABLEHOOKS_RETENTION_DAYS`, whole, on its own alarm time
 * (docs/definition.md, "Retention").
 *
 * The stack runs on the real clock and a retention is whole days, so a
 * request is aged by writing to the object's database file, as
 * `accounts-mail.test.ts` ages a code: its identifier's time and when it
 * was received moved three days back, with the rows that name it. The
 * stack is then deployed again with a retention of two days. The object's
 * new instance reads what is left as it starts (`Pruning.schedule`), finds
 * a request it may prune now, and asks retention's time for a few seconds
 * on: the alarm fires and the request goes, its deliveries, attempts and
 * change log rows with it, while a request received today stays. The
 * rules themselves, the bound, the held rule and the wake-ups are
 * `adapters/sqlite`'s `Retention.test.ts`, on a `TestClock`.
 */
import { Database } from "bun:sqlite";
import {
  afterAll as afterAllBun,
  beforeAll as beforeAllBun,
  expect,
} from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as Test from "@alchemy.run/test/Bun";
import * as RequestIds from "@durablehooks/delivery/domain/RequestId";
import type { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { DateTime, Duration, Effect, Schedule, Schema } from "effect";
import * as StageFiles from "../support/StageFiles.ts";
import * as Stack from "./Stack.ts";

// Sign-in off, as `bun run dev` runs it: any environment can be used.
process.env["DURABLEHOOKS_AUTH"] = "false";

const retentionSetting = "DURABLEHOOKS_RETENTION_DAYS";

// Put back when the file ends; shortened below, and the stack deployed again.
Stack.setting(retentionSetting, "30");

const { test, stack, redeploy } = Stack.make();
const { newEnvironment, timeout } = Stack;

let receiver: ReturnType<typeof Bun.serve>;

beforeAllBun(() => {
  receiver = Bun.serve({ port: 0, fetch: () => new Response("thanks") });
});

afterAllBun(() => receiver.stop(true));

/**
 * The environment's database file: the object's, in whichever folder of
 * the stage's environment objects holds it. Its name is workerd's, from
 * the namespace's unique key and the environment's identifier.
 */
const databaseOf = (environmentId: string): string => {
  const names = StageFiles.remember(Test.defaultStage(), StageFiles.noNames());
  for (const worker of names.workers) {
    const folder = join(StageFiles.alchemy, "local", `${worker}-Environment`);
    if (!existsSync(folder)) continue;
    const file = `${StageFiles.durableObjectFile(`${worker}-Environment`, environmentId)}.sqlite`;
    if (readdirSync(folder).includes(file)) return join(folder, file);
  }
  throw new Error(`No database file for ${environmentId}`);
};

/**
 * Moves a request three days back, as if it had been received then: its
 * identifier made then (the time half, the random half kept), and every
 * row that names it renamed. Answers its new identifier.
 */
const age = (file: string, requestId: RequestId): RequestId => {
  const then = DateTime.subtract(DateTime.nowUnsafe(), { days: 3 });
  const aged = `${RequestIds.floor(then).slice(0, 14)}${requestId.slice(14)}`;
  const db = new Database(file);
  try {
    db.transaction(() => {
      db.run(`update requests set id = ?, received_at = ? where id = ?`, [
        aged,
        DateTime.toEpochMillis(then),
        requestId,
      ]);
      db.run(`update deliveries set request_id = ? where request_id = ?`, [
        aged,
        requestId,
      ]);
      db.run(`update change_log set subject_id = ? where subject_id = ?`, [
        aged,
        requestId,
      ]);
    })();
  } finally {
    db.close();
  }
  return Schema.decodeUnknownSync(RequestIds.RequestId)(aged);
};

/** How many rows of a table in the file name any of `ids`. */
const rowsNaming = (
  file: string,
  table: string,
  column: string,
  ids: ReadonlyArray<string>,
): number => {
  const db = new Database(file, { readonly: true });
  try {
    const row = db
      .query(
        `select count(*) as n from ${table} where ${column} in (${ids.map(() => "?").join(",")})`,
      )
      .get(...ids) as { n: number };
    return row.n;
  } finally {
    db.close();
  }
};

test(
  "a request older than the retention goes whole on the object's alarm, and one received today stays",
  Effect.gen(function* () {
    const { ingestUrl, apiUrl } = yield* stack;
    const environmentId = yield* newEnvironment;
    const api = yield* Stack.client(apiUrl);
    yield* Test.getWhenReady(
      `${apiUrl}/v1/environments/${environmentId}/routing`,
    );
    yield* api.routing.apply({
      query: {},
      params: { environmentId },
      payload: Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: { app: { url: `http://localhost:${receiver.port}/` } },
        connections: [{ source: "stripe", destination: "app" }],
      }),
    });

    const old = yield* Stack.post(ingestUrl, environmentId, "/stripe");
    const today = yield* Stack.post(ingestUrl, environmentId, "/stripe");
    for (const deliveryId of [...old.deliveries, ...today.deliveries]) {
      const settled = yield* Stack.settled(api, environmentId, deliveryId);
      expect(settled.delivery.status).toBe("delivered");
    }

    const file = databaseOf(environmentId);
    const aged = age(file, old.id);
    // Thirty days kept: three days old is not pruned, and reads as stored.
    const before = yield* api.requests.get({
      params: { environmentId, requestId: aged },
    });
    expect(before.id).toBe(aged);
    const [oldDelivery] = old.deliveries;

    // Two days kept, read when the stack is deployed.
    process.env[retentionSetting] = "2";
    yield* redeploy;

    // The new instance finds it due as it starts, and its alarm prunes it.
    const gone = yield* api.requests
      .get({ params: { environmentId, requestId: aged } })
      .pipe(
        Effect.flatMap(() => Effect.fail("still there" as const)),
        Effect.catchTag("RequestNotFound", (missing) =>
          Effect.succeed(missing),
        ),
        Effect.retry({
          schedule: Schedule.spaced(Duration.millis(500)),
          times: 80,
        }),
      );
    expect(gone._tag).toBe("RequestNotFound");

    // Whole: its delivery, the delivery's attempts and every change log
    // row about either.
    const missingDelivery = yield* api.deliveries
      .get({ params: { environmentId, deliveryId: oldDelivery! } })
      .pipe(Effect.flip);
    expect(missingDelivery._tag).toBe("DeliveryNotFound");
    expect(rowsNaming(file, "attempts", "delivery_id", old.deliveries)).toBe(0);
    expect(
      rowsNaming(file, "change_log", "subject_id", [aged, ...old.deliveries]),
    ).toBe(0);

    // Received today: kept, with its delivery and its history.
    const kept = yield* api.requests.get({
      params: { environmentId, requestId: today.id },
    });
    expect(kept.id).toBe(today.id);
    const keptDelivery = yield* Stack.settled(
      api,
      environmentId,
      today.deliveries[0]!,
    );
    expect(keptDelivery.delivery.status).toBe("delivered");
    expect(
      rowsNaming(file, "change_log", "subject_id", [today.id]),
    ).toBeGreaterThan(0);
  }),
  timeout,
);
