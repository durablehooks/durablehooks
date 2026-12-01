/**
 * The alerts context's `Audience` on the control database: an
 * environment's name, its workspace's, and the confirmed addresses of the
 * members who are mailed its alerts, in one statement, as every method on
 * the control database is.
 *
 * Members are read from the sign-in system's tables (`member`, `user`).
 * Only an address an account has confirmed is mailed, so an alert never
 * goes to an address nobody proved. A local environment (`local_to`, one
 * member's own) is mailed to that member alone.
 *
 * With sign-in off there is no directory: the environment is named by its
 * identifier, or `local` for the stack's default one, and has no members
 * (`layerFor(false)`), as ingest and the meter decide from the same switch.
 */
import { Audience } from "@durablehooks/alerts/application/Audience";
import { NotSentNow } from "@durablehooks/alerts/application/SendFailures";
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import { sql } from "drizzle-orm";
import { Effect, Layer, Option, Schema } from "effect";
import { ControlDatabase } from "./ControlDatabase.ts";

const Rows = Schema.Array(
  Schema.Struct({
    environment: Schema.String,
    workspace: Schema.NullOr(Schema.String),
    members: Schema.fromJsonString(Schema.Array(Schema.String)),
  }),
);
const decodeRows = Schema.decodeUnknownEffect(Rows);

/** The question, for one environment. Exported for its test. */
export const audienceQuery = (environmentId: EnvironmentId.EnvironmentId) =>
  sql`SELECT e.name AS "environment", o.name AS "workspace", (SELECT json_group_array(u.email) FROM "member" AS m JOIN "user" AS u ON u.id = m."userId" WHERE m."organizationId" = e.workspace_id AND u."emailVerified" = 1 AND (e.local_to IS NULL OR m."userId" = e.local_to)) AS "members" FROM environments AS e LEFT JOIN "organization" AS o ON o.id = e.workspace_id WHERE e.id = ${environmentId}`;

/** `Audience` on the directory: one statement. */
export const layer = Layer.effect(
  Audience,
  Effect.gen(function* () {
    const db = yield* ControlDatabase;
    const of = Effect.fn("Audience.of")(function* (
      environmentId: EnvironmentId.EnvironmentId,
    ) {
      const rows = yield* db.all(audienceQuery(environmentId)).pipe(
        Effect.flatMap(decodeRows),
        Effect.mapError(
          () =>
            new NotSentNow({
              reason: "the directory could not be read",
            }),
        ),
      );
      const [row] = rows;
      yield* Effect.annotateCurrentSpan(
        "durablehooks.alert.recipients",
        row?.members.length ?? 0,
      );
      return Option.fromNullishOr(row);
    });
    return Audience.of({ of });
  }),
);

/** With sign-in off: named by its identifier, and nobody to mail. */
export const unlisted = Layer.succeed(
  Audience,
  Audience.of({
    of: (environmentId) =>
      Effect.succeed(
        Option.some({
          environment: environmentId,
          workspace: null,
          members: [],
        }),
      ),
  }),
);

/** The directory with sign-in on, nobody with it off. */
export const layerFor = (signIn: boolean) => (signIn ? layer : unlisted);
