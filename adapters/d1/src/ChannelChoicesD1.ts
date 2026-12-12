/**
 * `ChannelChoices` on the control database: the `notice_channels` table,
 * one row per saved choice, including the original row keyed `slack`.
 * The admin Worker writes it; the notifier reads it, through a cache of
 * its own (`CachedChannelChoices.ts`).
 *
 * Append only if the submitted revision immediately follows the current
 * one. SQLite evaluates the guard and the insert in one statement, so
 * concurrent editors cannot both win. The revision in the operator log
 * identifies the full set of destinations even when its label is cut.
 */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { ChannelChoices } from "@durablehooks/notices/application/ChannelChoices";
import {
  ChannelChoice,
  ChosenChannel,
} from "@durablehooks/notices/domain/SlackChannels";
import { desc, sql } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import { ControlDatabase } from "./ControlDatabase.ts";
import { noticeChannels } from "./schema.ts";

const Row = Schema.Struct({
  revision: Schema.Int,
  growthId: Schema.String,
  growthName: Schema.String,
  alertsId: Schema.NullOr(Schema.String),
  alertsName: Schema.NullOr(Schema.String),
  usageId: Schema.NullOr(Schema.String),
  usageName: Schema.NullOr(Schema.String),
  deploysId: Schema.NullOr(Schema.String),
  deploysName: Schema.NullOr(Schema.String),
  chosenAt: Schema.DateTimeUtcFromMillis,
  chosenBy: Schema.String,
});
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row));

const destination = (id: string | null, name: string | null) =>
  id === null ? null : new ChosenChannel({ id, name: name ?? "" });

const choiceOf = (row: typeof Row.Type): ChannelChoice =>
  new ChannelChoice({
    revision: row.revision,
    growth: new ChosenChannel({ id: row.growthId, name: row.growthName }),
    alerts: destination(row.alertsId, row.alertsName),
    usage: destination(row.usageId, row.usageName),
    deploys: destination(row.deploysId, row.deploysName),
    at: row.chosenAt,
    by: row.chosenBy,
  });

export const layer = Layer.effect(
  ChannelChoices,
  Effect.gen(function* () {
    const db = yield* ControlDatabase;

    const read = Effect.gen(function* () {
      const rows = yield* decodeRows(
        yield* db
          .select({
            revision: noticeChannels.revision,
            growthId: noticeChannels.growthId,
            growthName: noticeChannels.growthName,
            alertsId: noticeChannels.alertsId,
            alertsName: noticeChannels.alertsName,
            usageId: noticeChannels.usageId,
            usageName: noticeChannels.usageName,
            deploysId: noticeChannels.deploysId,
            deploysName: noticeChannels.deploysName,
            chosenAt: noticeChannels.chosenAt,
            chosenBy: noticeChannels.chosenBy,
          })
          .from(noticeChannels)
          .orderBy(desc(noticeChannels.revision))
          .limit(1),
      );
      return Option.map(Option.fromNullishOr(rows[0]), choiceOf);
    }).pipe(
      failAs("ChannelChoices.read"),
      Effect.withSpan("ChannelChoices.read"),
    );

    const choose = Effect.fn("ChannelChoices.choose")(function* (
      choice: ChannelChoice,
    ) {
      const rows = yield* db.all(sql`
        INSERT INTO notice_channels (
          key, revision, growth_id, growth_name, alerts_id, alerts_name,
          usage_id, usage_name, deploys_id, deploys_name, chosen_at, chosen_by
        )
        SELECT ${"slack:" + choice.revision}, ${choice.revision},
          ${choice.growth.id}, ${choice.growth.name},
          ${choice.alerts?.id ?? null}, ${choice.alerts?.name ?? null},
          ${choice.usage?.id ?? null}, ${choice.usage?.name ?? null},
          ${choice.deploys?.id ?? null}, ${choice.deploys?.name ?? null},
          ${DateTime.toEpochMillis(choice.at)}, ${choice.by}
        WHERE ${choice.revision} = (SELECT coalesce(max(revision), 0) + 1 FROM notice_channels)
        RETURNING revision
      `);
      return rows.length === 1;
    }, failAs("ChannelChoices.choose"));

    return ChannelChoices.of({ read, readNow: read, choose });
  }),
);
