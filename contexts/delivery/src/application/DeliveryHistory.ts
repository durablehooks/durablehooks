/**
 * The port to this context's own history: the events of the change log
 * about a request and its deliveries, read back for the request's timeline
 * (`Timelines`, docs/timeline.md, "Where it comes from").
 *
 * Most of a timeline is in the rows themselves: the request, its
 * deliveries and their attempts. Some is only in the log: a check made
 * again, a replay and who asked for it, a destination's new URL, a wait
 * for a machine, a pause ended. The log is written in the same
 * transaction as each change, so what it says happened, happened.
 *
 * The log is customer data: its rows about a request live exactly as long
 * as the request (docs/timeline.md).
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type Effect } from "effect";
import type { DeliveryEvent } from "../domain/DeliveryEvent.ts";

export class DeliveryHistory extends Context.Service<
  DeliveryHistory,
  {
    /**
     * Every event whose subject is one of `subjects` (a request's or a
     * delivery's identifier), in the order they were written. A row of a
     * kind this build does not know is passed over.
     */
    readonly about: (
      subjects: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<DeliveryEvent>, PersistenceError>;
  }
>()("@durablehooks/delivery/application/DeliveryHistory") {}
