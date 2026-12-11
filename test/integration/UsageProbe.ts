/**
 * A Worker for `usage-object.test.ts` alone, never part of the stack people
 * run: it calls an environment's object the way the Workers do, through
 * `EnvironmentClient`, over plain HTTP the test can reach, and it is the
 * usage queue's consumer, keeping every message it is given, as sent.
 *
 * Usage has calls no public endpoint makes (`settleUsage`, `usageHours`,
 * the reports `purge` answers), and its reports leave on a queue the meter
 * Worker would otherwise consume, settling them out of the test's sight.
 * So the object's real handlers, which the types do not check, are reached
 * from here: its alarm, its calls, and what it puts on the queue.
 *
 * Routes, each answering the JSON form of what the call answers, 410 for
 * an environment that is gone:
 *
 * - `POST /environments/<id>/receive` with `{ path, body }`
 * - `POST /environments/<id>/secret` with `{ source, secret }`: sets a
 *   source's secret
 * - `POST /environments/<id>/routing` with a routing definition
 * - `GET /environments/<id>/usage`: `usageHours`
 * - `POST /environments/<id>/settle` with settled hours
 * - `POST /environments/<id>/pause`, `/resume`, `/purge`
 * - `GET /environments/<id>/deliveries/<deliveryId>`
 * - `POST /environments/<id>/verify/<requestId>`: checks a held request
 *   again (`verifyRequest`)
 * - `POST /environments/<id>/test` with `{ source, body }`: a test event,
 *   with no fault
 * - `GET /reports`: every message the queue gave, oldest first
 *
 * The messages are kept in the isolate's memory: the local runtime runs
 * one isolate per Worker, so the consumer and `fetch` share them.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import type { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Environment } from "@durablehooks/environment/Environment";
import {
  CheckedAgainWire,
  DeliveryDetailWire,
  EnvironmentGone,
  MeterHoursWire,
  ReceivedWire,
  RoutingDefinitionWire,
  SettledHoursWire,
  SinceWire,
  UsageReportsWire,
} from "@durablehooks/environment/EnvironmentRpc";
import * as EnvironmentClient from "@durablehooks/environment/EnvironmentClient";
import { EnvironmentHost } from "@durablehooks/environment/EnvironmentHost";
import { UsageReportQueue } from "@durablehooks/environment/UsageReportQueueResource";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { RuntimeContext } from "alchemy";
import { Effect, Redacted, Schema, Stream } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

/** Every message the usage queue gave this isolate, as it came. */
const messages: Array<unknown> = [];

const ReceiveBody = Schema.Struct({ path: Schema.String, body: Schema.String });
const SecretBody = Schema.Struct({
  source: Schema.String,
  secret: Schema.String,
});

const TestBody = Schema.Struct({
  source: Schema.String,
  body: Schema.String,
});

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
        const [, id, operation, argument] = parts;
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
            case "secret":
              return body.pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(SecretBody)),
                Effect.flatMap((input) =>
                  environment.setSourceSecret({
                    source: input.source,
                    secret: Redacted.make(input.secret),
                    keepPreviousSeconds: 0,
                    setBy: "probe",
                  }),
                ),
                Effect.as(null),
              );
            case "routing":
              return body.pipe(
                Effect.flatMap(
                  Schema.decodeUnknownEffect(RoutingDefinitionWire),
                ),
                Effect.flatMap(environment.applyRouting),
                Effect.as(null),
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
            case "pause":
              return environment
                .pause()
                .pipe(Effect.flatMap(Schema.encodeEffect(SinceWire)));
            case "resume":
              return environment.resume().pipe(Effect.as(null));
            case "purge":
              return environment
                .purge()
                .pipe(Effect.flatMap(Schema.encodeEffect(UsageReportsWire)));
            case "deliveries":
              return environment
                .getDelivery((argument ?? "") as DeliveryId)
                .pipe(Effect.flatMap(Schema.encodeEffect(DeliveryDetailWire)));
            case "replay":
              return environment
                .replayRequest((argument ?? "") as RequestId, null)
                .pipe(Effect.as(null));
            case "verify":
              return environment
                .verifyRequest((argument ?? "") as RequestId)
                .pipe(Effect.flatMap(Schema.encodeEffect(CheckedAgainWire)));
            case "test":
              return body.pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(TestBody)),
                Effect.flatMap((input) =>
                  environment.testEvent({
                    source: input.source,
                    headers: { "content-type": "application/json" },
                    body: new TextEncoder().encode(input.body),
                    fault: null,
                  }),
                ),
                Effect.flatMap(Schema.encodeEffect(ReceivedWire)),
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
