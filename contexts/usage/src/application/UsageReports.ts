/**
 * The port a usage report is sent through. The host fills it with a queue
 * to the meter Worker, which writes reports to the ledger and says which
 * hours it holds.
 *
 * Taking a report is not the ledger holding it: the environment keeps
 * every hour unsettled until it is told so, and sends it again until then.
 */
import { Context, type Effect, Schema } from "effect";
import type { UsageReport } from "../domain/UsageReport.ts";

/** The reports could not be sent. Nothing was marked sent. */
export class UsageReportsError extends Schema.TaggedError<UsageReportsError>()(
  "UsageReportsError",
  {
    cause: Schema.Defect(),
  },
) {}

export class UsageReports extends Context.Service<
  UsageReports,
  {
    readonly send: (
      reports: ReadonlyArray<UsageReport>,
    ) => Effect.Effect<void, UsageReportsError>;
  }
>()("@durablehooks/usage/application/UsageReports") {}
