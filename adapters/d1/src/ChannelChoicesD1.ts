/**
 * `ChannelChoices` on the control database: the `notice_channels` table,
 * one row keyed `slack`, the Slack channels an operator chose for notices.
 * The admin Worker writes it; the notifier reads it, through a cache of
 * its own (`CachedChannelChoices.ts`).
 *
 * Each method is one statement, since D1 holds no transaction: a choice is
 * an upsert of the whole row, so two operators choosing at once leave one
 * choice whole, never half of each. `readNow` and `read` are the same here:
 * this adapter keeps nothing.
 */
import { failAs } from "@durablehooks/kernel/PersistenceError";
import { ChannelChoices } from "@durablehooks/notices/application/ChannelChoices";
import {
  ChannelChoice,
  ChosenChannel,
} from "@durablehooks/notices/domain/SlackChannels";
import { eq } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import { ControlDatabase } from "./ControlDatabase.ts";
import { noticeChannels } from "./schema.ts";

/** The one row's key. */
const key = "slack";

const Row = Schema.Struct({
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
          .where(eq(noticeChannels.key, key)),
      );
      return Option.map(Option.fromNullishOr(rows[0]), choiceOf);
    }).pipe(
      failAs("ChannelChoices.read"),
      Effect.withSpan("ChannelChoices.read"),
    );

    const choose = Effect.fn("ChannelChoices.choose")(function* (
      choice: ChannelChoice,
    ) {
      const row = {
        growthId: choice.growth.id,
        growthName: choice.growth.name,
        alertsId: choice.alerts?.id ?? null,
        alertsName: choice.alerts?.name ?? null,
        usageId: choice.usage?.id ?? null,
        usageName: choice.usage?.name ?? null,
        deploysId: choice.deploys?.id ?? null,
        deploysName: choice.deploys?.name ?? null,
        chosenAt: DateTime.toEpochMillis(choice.at),
        chosenBy: choice.by,
      };
      yield* db
        .insert(noticeChannels)
        .values({ key, ...row })
        .onConflictDoUpdate({ target: noticeChannels.key, set: row });
    }, failAs("ChannelChoices.choose"));

    return ChannelChoices.of({ read, readNow: read, choose });
  }),
);
