/**
 * Turns a context's events into rows of the change log. Each repository
 * inserts the rows in the same transaction as the change they record.
 */
import { DateTime, Effect, type Schema } from "effect";
import type { changeLog } from "./schema.ts";

type ChangeLogRow = typeof changeLog.$inferInsert;

export const rows = <
  Event extends { readonly _tag: string; readonly occurredAt: DateTime.Utc },
  E,
>(
  events: ReadonlyArray<Event>,
  options: {
    /** Encodes an event to its JSON form. */
    readonly encode: (event: Event) => Effect.Effect<Schema.Json, E>;
    /** The identifier of the thing an event is about. */
    readonly subjectId: (event: Event) => string;
  },
): Effect.Effect<Array<ChangeLogRow>, E> =>
  Effect.forEach(events, (event) =>
    Effect.map(options.encode(event), (payload) => ({
      occurredAt: DateTime.toEpochMillis(event.occurredAt),
      kind: event._tag,
      subjectId: options.subjectId(event),
      payload,
    })),
  );
