/** One read-only handoff for CLI and MCP. Select fields explicitly so a
 * provider's input, destination URLs and user labels cannot enter a prompt. */
import type { Timeline } from "@durablehooks/api/Timeline";
import { AttemptStep } from "@durablehooks/delivery/domain/RequestTimeline";
import { DeliveryStatus } from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Schema } from "effect";

const attempt = Schema.Struct({
  attemptId: AttemptStep.fields.attemptId,
  number: AttemptStep.fields.number,
  outcome: AttemptStep.fields.outcome,
  responseStatus: AttemptStep.fields.status,
  durationMs: AttemptStep.fields.durationMillis,
});
export const Summary = Schema.Struct({
  requestId: RequestId,
  held: Schema.Boolean,
  verification: Schema.NullOr(Schema.String),
  deliveries: Schema.Array(
    Schema.Struct({
      deliveryId: DeliveryId,
      status: DeliveryStatus,
      attempts: Schema.Int,
      history: Schema.Array(attempt),
      omittedAttempts: Schema.Int,
    }),
  ),
});

export const describe = ({
  request,
  lanes,
}: Timeline): typeof Summary.Type => ({
  requestId: request.id,
  held: request.held,
  verification: request.verification?.status ?? null,
  deliveries: lanes.map(({ deliveryId, status, attempts, steps }) => {
    const history = steps
      .filter((step) => step._tag === "Attempt")
      .map((step) => ({
        attemptId: step.attemptId,
        number: step.number,
        outcome: step.outcome,
        responseStatus: step.status,
        durationMs: step.durationMillis,
      }));
    return {
      deliveryId,
      status,
      attempts,
      history,
      omittedAttempts: attempts - history.length,
    };
  }),
});
