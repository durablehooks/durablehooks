/** Inspect receipt, verification, routing and delivery as a single trace. */
import { TimelineGroup } from "@durablehooks/api/Api";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Effect, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { sessionEnded, answerOf, client, environment, show } from "../Dh.ts";
import { pretty } from "../CommandResult.ts";
export const timeline = Command.make(
  "timeline",
  {
    summary: Flag.Boolean("summary").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Only identifiers, verification and delivery states",
      ),
    ),
    requestId: Argument.String("request").pipe(Argument.withSchema(RequestId)),
  },
  Effect.fn(function* ({ requestId, summary }) {
    const api = yield* client;
    const result = yield* api.timeline
      .request({ params: { environmentId: yield* environment, requestId } })
      .pipe(sessionEnded);
    if (summary)
      return yield* show(
        Schema.Struct({
          requestId: RequestId,
          held: Schema.Boolean,
          verification: Schema.NullOr(Schema.String),
          deliveries: Schema.Array(
            Schema.Struct({
              deliveryId: DeliveryId,
              status: Schema.String,
              attempts: Schema.Int,
            }),
          ),
        }),
        {
          requestId,
          held: result.request.held,
          verification: result.request.verification?.status ?? null,
          deliveries: result.lanes.map(({ deliveryId, status, attempts }) => ({
            deliveryId,
            status,
            attempts,
          })),
        },
        pretty,
      );
    yield* show(answerOf(TimelineGroup.endpoints.request), result, pretty);
  }),
).pipe(
  Command.withDescription(
    "Show a request’s timeline from receipt through every delivery",
  ),
);
export const attempt = Command.make(
  "attempt",
  {
    deliveryId: Argument.String("delivery").pipe(
      Argument.withSchema(DeliveryId),
    ),
    attemptId: Argument.String("attempt").pipe(Argument.withSchema(AttemptId)),
  },
  Effect.fn(function* ({ deliveryId, attemptId }) {
    const api = yield* client;
    const result = yield* api.timeline
      .attempt({
        params: { environmentId: yield* environment, deliveryId, attemptId },
      })
      .pipe(sessionEnded);
    yield* show(answerOf(TimelineGroup.endpoints.attempt), result, pretty);
  }),
).pipe(
  Command.withDescription(
    "Inspect one attempt including its response. Can contain sensitive data.",
  ),
);
