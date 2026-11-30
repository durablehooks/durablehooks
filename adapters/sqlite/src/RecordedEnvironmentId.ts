/**
 * Which environment this database belongs to, as its own rows say: every
 * request is stored with its environment's identifier.
 *
 * The environment's object is reached by that identifier, but is not told
 * it on every call (an alarm carries nothing), and keeps it once one does.
 * An environment that already held requests before it started keeping it
 * is found from them instead, so hours counted before then can still be
 * reported. Like `ChangeLog`, it is a read for the host, behind no port:
 * no use case decides anything from it.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Effect, Option, Schema } from "effect";
import { Database } from "./Database.ts";
import { failAs } from "./failAs.ts";
import { requests } from "./schema.ts";

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ environmentId: EnvironmentId })),
);

/** The identifier on the first request stored, if any is. */
export const read = Effect.gen(function* () {
  const db = yield* Database;
  const rows = yield* db
    .select({ environmentId: requests.environmentId })
    .from(requests)
    .limit(1);
  const [row] = yield* decodeRows(rows);
  return Option.fromNullishOr(row?.environmentId);
}).pipe(
  failAs("RecordedEnvironmentId.read"),
  Effect.withSpan("RecordedEnvironmentId.read"),
);
