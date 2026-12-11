/**
 * A Worker for `usage-object.test.ts` alone, never part of the stack people
 * run: it calls an environment's object the way the Workers do, through
 * `EnvironmentClient`, over plain HTTP the test can reach, and it is the
 * usage queue's consumer, keeping every message it is given, as sent.
 *
 * Usage has calls no public endpoint makes (`settleUsage`, `usageHours`),
 * and its reports leave on a queue the meter
 * Worker would otherwise consume, settling them out of the test's sight.
 * So the object's real handlers, which the types do not check, are reached
 * from here: its alarm, its calls, and what it puts on the queue.
 *
 * Routes, each answering the JSON form of what the call answers, 410 for
 * an environment that is gone:
 *
 * - `POST /environments/<id>/receive` with `{ path, body }`
 * - `GET /environments/<id>/usage`: `usageHours`
 * - `POST /environments/<id>/settle` with settled hours
 * - `GET /reports`: every message the queue gave, oldest first
 *
 * The messages are kept in the isolate's memory: the local runtime runs
 * one isolate per Worker, so the consumer and `fetch` share them.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Environment } from "@durablehooks/environment/Environment";
import {
  EnvironmentGone,
  MeterHoursWire,
  ReceivedWire,
  SettledHoursWire,
} from "@durablehooks/environment/EnvironmentRpc";
import * as EnvironmentClient from "@durablehooks/environment/EnvironmentClient";
import { EnvironmentHost } from "@durablehooks/environment/EnvironmentHost";
import { UsageReportQueue } from "@durablehooks/environment/UsageReportQueueResource";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { RuntimeContext } from "alchemy";
import { Effect, Schema, Stream } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

/** Every message the usage queue gave this isolate, as it came. */
const messages: Array<unknown> = [];

const ReceiveBody = Schema.Struct({ path: Schema.String, body: Schema.String });
const isGone = Schema.is(EnvironmentGone);

export default class UsageProbe extends Cloudflare.Worker<UsageProbe>()(
  "UsageProbe",
  { main: import.meta.url },
  Effect.gen(function* () {
    const environments = yield* Environment.from(EnvironmentHost);
    const queue = yield* UsageReportQueue;

    yield* Cloudflare.Queues.consumeQueueMessages(
      queue,
      // Handed over at once: a test waits for what reaches the probe.
      { batchSize: 10, maxWaitTime: "0 millis" },
      (incoming) =>
        incoming.pipe(
          Stream.runForEach((message) =>
            Effect.sync(() => {
              messages.push(message.body);
              message.ack();
            }),
          ),
        ),
    );

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const url = new URL(request.url, "http://probe");
        const parts = url.pathname.split("/").filter((part) => part !== "");
        if (parts[0] === "reports") {
          return HttpServerResponse.jsonUnsafe(messages);
        }
        const [, id, operation] = parts;
        if (parts[0] !== "environments" || id === undefined) {
          return HttpServerResponse.text("not found", { status: 404 });
        }
        const environmentId =
          yield* Schema.decodeUnknownEffect(EnvironmentId)(id);
        const environment = EnvironmentClient.make(environments, environmentId);
        const body = request.method === "POST" ? request.json : Effect.void;
        const answer = ((): Effect.Effect<unknown, unknown, RuntimeContext> => {
          switch (operation) {
            case "receive":
              return body.pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(ReceiveBody)),
                Effect.flatMap((input) =>
                  environment.receive({
                    environmentId,
                    method: "POST",
                    path: input.path,
                    query: "",
                    headers: { "content-type": "application/json" },
                    body: new TextEncoder().encode(input.body),
                  }),
                ),
                Effect.flatMap(Schema.encodeEffect(ReceivedWire)),
              );
            case "usage":
              return environment
                .usageHours(50)
                .pipe(Effect.flatMap(Schema.encodeEffect(MeterHoursWire)));
            case "settle":
              return body.pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(SettledHoursWire)),
                Effect.flatMap(environment.settleUsage),
                Effect.as(null),
              );
            default:
              return Effect.fail("no such operation" as const);
          }
        })();
        return yield* answer.pipe(
          Effect.map((value) => HttpServerResponse.jsonUnsafe(value ?? null)),
          Effect.catch((error) =>
            Effect.succeed(
              isGone(error)
                ? HttpServerResponse.text("gone", { status: 410 })
                : HttpServerResponse.text(String(error), { status: 500 }),
            ),
          ),
        );
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Cloudflare.Queues.EventSourceLive)),
) {}
