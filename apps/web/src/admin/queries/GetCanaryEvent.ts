import { CanaryEvent, CanaryEventId } from "@durablehooks/api/Canary";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { CanaryTag } from "./tags.ts";

/**
 * One of the canary's events, with every step of its check. An open one
 * changes as the canary checks it, so it is read again while it is shown.
 */
export class GetCanaryEvent extends Query.Service<GetCanaryEvent>()(
  "canary/GetCanaryEvent",
  {
    args: { eventId: CanaryEventId },
    success: CanaryEvent,
    error: Failure.Failure,
    staleTime: "10 seconds",
    refetchInterval: "1 minute",
    tags: [CanaryTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ eventId }) =>
        api.canary
          .event({ params: { eventId } })
          .pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
