import { defaultLogPageSize } from "@durablehooks/api/AdminApi";
import { OperatorLogPage } from "@durablehooks/tenancy/application/OperatorLog";
import {
  ActionName,
  OperatorActionId,
  Outcome,
  TargetKind,
} from "@durablehooks/tenancy/domain/OperatorAction";
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { LogTag } from "./tags.ts";

/** What one thing an action was done to is named by: its kind and identifier. */
export const LogTarget = Schema.Struct({ kind: TargetKind, id: Schema.String });
export type LogTarget = typeof LogTarget.Type;

/**
 * One page of the operator log, newest first, narrowed as asked: to one
 * operator, action, outcome or target. The Log reads it, and so do the
 * environment's and the person's screens, for what was done to them. Read
 * again every few seconds while it is shown, and at once after this app
 * changes anything: every change is in the log.
 */
export class ListLog extends Query.Service<ListLog>()("log/ListLog", {
  args: {
    before: Schema.optional(OperatorActionId),
    limit: Schema.optional(Schema.Int),
    operator: Schema.optional(Schema.String),
    action: Schema.optional(ActionName),
    outcome: Schema.optional(Outcome),
    target: Schema.optional(LogTarget),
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
      return ({ before, limit, operator, action, outcome, target }) =>
        api.log
          .list({
            query: {
              before,
              limit: limit ?? defaultLogPageSize,
              operator,
              action,
              outcome,
              targetKind: target?.kind,
              targetId: target?.id,
            },
          })
          .pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
