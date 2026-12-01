/**
 * `AlertState` on the environment database: `alert_destinations`, when
 * each destination's last "opened" alert was sent, and `alert_issues`,
 * each live issue alerts heard open, told or held.
 *
 * Claiming an opening is one upsert that writes only over a time before
 * the window (`setWhere`), so of two issues of a destination opening at
 * once only one is told; the one that lost reads the time that won. The
 * tables hold a row per destination and per live issue, so a list of the
 * held is a scan of a few rows.
 */
import { AlertIssue } from "@durablehooks/alerts/domain/Alert";
import {
  AlertState,
  type Standing,
} from "@durablehooks/alerts/application/AlertState";
import { asc, eq, inArray, lte } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import * as BoundParameters from "./BoundParameters.ts";
import { Database } from "./Database.ts";
import { failAs } from "./failAs.ts";
import { alertDestinations, alertIssues } from "./schema.ts";

const IssueJson = Schema.toCodecJson(AlertIssue);
const encodeIssue = Schema.encodeEffect(IssueJson);
// Written by this code: a row that does not decode is a defect.
const decodeIssue = Schema.decodeUnknownEffect(IssueJson);

const decodeTimes = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ at: Schema.DateTimeUtcFromMillis })),
);

const decodeStanding = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      standing: Schema.Literals(["told", "held"]),
      issue: Schema.Unknown,
    }),
  ),
);

const decodeHeld = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      issue: Schema.Unknown,
      until: Schema.DateTimeUtcFromMillis,
    }),
  ),
);

export const layer = Layer.effect(
  AlertState,
  Effect.gen(function* () {
    const db = yield* Database;

    const claimOpening = Effect.fn("AlertState.claimOpening")(function* (
      destination: string,
      at: DateTime.Utc,
      since: DateTime.Utc,
    ) {
      const claimed = yield* db
        .insert(alertDestinations)
        .values({ destination, openedAlertAt: DateTime.toEpochMillis(at) })
        .onConflictDoUpdate({
          target: alertDestinations.destination,
          set: { openedAlertAt: DateTime.toEpochMillis(at) },
          setWhere: lte(
            alertDestinations.openedAlertAt,
            DateTime.toEpochMillis(since),
          ),
        })
        .returning({ at: alertDestinations.openedAlertAt });
      if (claimed.length > 0) {
        return Option.none<DateTime.Utc>();
      }
      const rows = yield* db
        .select({ at: alertDestinations.openedAlertAt })
        .from(alertDestinations)
        .where(eq(alertDestinations.destination, destination))
        .limit(1);
      const [row] = yield* decodeTimes(rows);
      // The upsert wrote nothing, so the row is there.
      return Option.some(row === undefined ? at : row.at);
    }, failAs("AlertState.claimOpening"));

    const write = (
      issue: AlertIssue,
      standing: Standing,
      until: DateTime.Utc | null,
    ) =>
      Effect.gen(function* () {
        const json = yield* encodeIssue(issue).pipe(Effect.orDie);
        const row = {
          destination: issue.destination,
          standing,
          heldUntil: until === null ? null : DateTime.toEpochMillis(until),
          issue: json,
        };
        yield* db
          .insert(alertIssues)
          .values({ issueId: issue.issueId, ...row })
          .onConflictDoUpdate({ target: alertIssues.issueId, set: row });
      });

    const told = Effect.fn("AlertState.told")(function* (
      issues: ReadonlyArray<AlertIssue>,
    ) {
      for (const issue of issues) {
        yield* write(issue, "told", null);
      }
    }, failAs("AlertState.told"));

    const hold = Effect.fn("AlertState.hold")(function* (
      issue: AlertIssue,
      until: DateTime.Utc,
    ) {
      yield* write(issue, "held", until);
    }, failAs("AlertState.hold"));

    const standing = Effect.fn("AlertState.standing")(function* (
      issueId: string,
    ) {
      const rows = yield* db
        .select({ standing: alertIssues.standing, issue: alertIssues.issue })
        .from(alertIssues)
        .where(eq(alertIssues.issueId, issueId))
        .limit(1);
      const [row] = yield* decodeStanding(rows);
      if (row === undefined) {
        return Option.none();
      }
      const issue = yield* decodeIssue(row.issue).pipe(Effect.orDie);
      return Option.some({ standing: row.standing, issue });
    }, failAs("AlertState.standing"));

    const forget = Effect.fn("AlertState.forget")(function* (
      issueIds: ReadonlyArray<string>,
    ) {
      for (const chunk of BoundParameters.chunks(issueIds, 1)) {
        yield* db
          .delete(alertIssues)
          .where(inArray(alertIssues.issueId, chunk));
      }
    }, failAs("AlertState.forget"));

    const held = Effect.gen(function* () {
      const rows = yield* db
        .select({ issue: alertIssues.issue, until: alertIssues.heldUntil })
        .from(alertIssues)
        .where(eq(alertIssues.standing, "held"))
        .orderBy(asc(alertIssues.issueId));
      const decoded = yield* decodeHeld(rows);
      return yield* Effect.forEach(decoded, (row) =>
        Effect.map(decodeIssue(row.issue).pipe(Effect.orDie), (issue) => ({
          issue,
          until: row.until,
        })),
      );
    }).pipe(failAs("AlertState.held"), Effect.withSpan("AlertState.held"));

    return AlertState.of({ claimOpening, told, hold, standing, forget, held });
  }),
);
