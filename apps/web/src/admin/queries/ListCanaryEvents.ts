import {
  CanaryEventId,
  CanaryEventPage,
  CanaryVerdict,
  defaultEventPageSize,
} from "@durablehooks/api/Canary";
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { CanaryTag } from "./tags.ts";

/**
 * One page of the canary's events, newest first, narrowed by scenario and
 * verdict. Read again every minute while it is shown, as the report is.
 */
export class ListCanaryEvents extends Query.Service<ListCanaryEvents>()(
  "canary/ListCanaryEvents",
  {
    args: {
      scenario: Schema.optional(Schema.String),
      verdict: Schema.optional(CanaryVerdict),
      before: Schema.optional(CanaryEventId),
    },
    success: CanaryEventPage,
    error: Failure.Failure,
    staleTime: "10 seconds",
    refetchInterval: "1 minute",
    tags: [CanaryTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ scenario, verdict, before }) =>
        api.canary
          .events({
            query: { scenario, verdict, before, limit: defaultEventPageSize },
          })
          .pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
