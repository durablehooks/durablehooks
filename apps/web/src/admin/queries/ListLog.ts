import { defaultLogPageSize } from "@durablehooks/api/AdminApi";
import { OperatorLogPage } from "@durablehooks/tenancy/application/OperatorLog";
import { OperatorActionId } from "@durablehooks/tenancy/domain/OperatorAction";
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { LogTag } from "./tags.ts";

/**
 * One page of the operator log, newest first. Read again every few seconds
 * while it is shown, and at once after this app changes anything.
 */
export class ListLog extends Query.Service<ListLog>()("log/ListLog", {
  args: {
    before: Schema.optional(OperatorActionId),
    limit: Schema.optional(Schema.Int),
  },
  success: OperatorLogPage,
  error: Failure.Failure,
  staleTime: "3 seconds",
  refetchInterval: "10 seconds",
  tags: [LogTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ before, limit }) =>
        api.log
          .list({ query: { before, limit: limit ?? defaultLogPageSize } })
          .pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
