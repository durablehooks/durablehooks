/**
 * `AlertSettingsRepository` on the environment database: the one row of
 * `alert_settings`. Each method is one statement: a change upserts the row,
 * so the first change makes it; reading a missing row is "nobody is told".
 *
 * The webhook's sealed bytes are read only by `sealedWebhook`, for the
 * alerter and a rotation: `get` reads what is shown in its place. A
 * re-encryption writes only over the bytes it read (`replaceSealed`), by
 * the nonce, ciphertext and key version, so a webhook set meanwhile is
 * kept.
 */
import {
  AlertSettings,
  type WebhookSummary,
} from "@durablehooks/alerts/domain/AlertSettings";
import { AlertSettingsRepository } from "@durablehooks/alerts/application/AlertSettingsRepository";
import type { SealedWebhook } from "@durablehooks/alerts/application/Cipher";
import { and, eq } from "drizzle-orm";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import { Database } from "./Database.ts";
import { failAs } from "./failAs.ts";
import { alertSettings } from "./schema.ts";

/** The one row of `alert_settings`. */
const rowId = 1;

const decodeShown = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      mail: Schema.Int,
      host: Schema.NullOr(Schema.String),
      lastFour: Schema.NullOr(Schema.String),
      setAt: Schema.NullOr(Schema.DateTimeUtcFromMillis),
      setBy: Schema.NullOr(Schema.String),
    }),
  ),
);

const noWebhook = {
  webhookCiphertext: null,
  webhookNonce: null,
  webhookKeyVersion: null,
  webhookHost: null,
  webhookLastFour: null,
  webhookSetAt: null,
  webhookSetBy: null,
};

export const layer = Layer.effect(
  AlertSettingsRepository,
  Effect.gen(function* () {
    const db = yield* Database;

    const get = Effect.gen(function* () {
      const rows = yield* db
        .select({
          mail: alertSettings.mail,
          host: alertSettings.webhookHost,
          lastFour: alertSettings.webhookLastFour,
          setAt: alertSettings.webhookSetAt,
          setBy: alertSettings.webhookSetBy,
        })
        .from(alertSettings)
        .where(eq(alertSettings.id, rowId))
        .limit(1);
      const [row] = yield* decodeShown(rows);
      if (row === undefined) {
        return AlertSettings.none;
      }
      const { host, lastFour, setAt, setBy } = row;
      return new AlertSettings({
        mail: row.mail === 1,
        webhook:
          host === null || lastFour === null || setAt === null || setBy === null
            ? null
            : { host, lastFour, setAt, setBy },
      });
    }).pipe(
      failAs("AlertSettingsRepository.get"),
      Effect.withSpan("AlertSettingsRepository.get"),
    );

    /** Upserts the row with `set`, made with `set` where there is none. */
    const upsert = (set: Partial<typeof alertSettings.$inferInsert>) =>
      db
        .insert(alertSettings)
        .values({ id: rowId, ...set })
        .onConflictDoUpdate({ target: alertSettings.id, set })
        .pipe(Effect.asVoid);

    const setMail = Effect.fn("AlertSettingsRepository.setMail")(function* (
      on: boolean,
    ) {
      yield* upsert({ mail: on ? 1 : 0 });
    }, failAs("AlertSettingsRepository.setMail"));

    const setWebhook = Effect.fn("AlertSettingsRepository.setWebhook")(
      function* (sealed: SealedWebhook, summary: WebhookSummary) {
        yield* upsert({
          webhookCiphertext: sealed.ciphertext,
          webhookNonce: sealed.nonce,
          webhookKeyVersion: sealed.keyVersion,
          webhookHost: summary.host,
          webhookLastFour: summary.lastFour,
          webhookSetAt: DateTime.toEpochMillis(summary.setAt),
          webhookSetBy: summary.setBy,
        });
      },
      failAs("AlertSettingsRepository.setWebhook"),
    );

    const removeWebhook = upsert(noWebhook).pipe(
      failAs("AlertSettingsRepository.removeWebhook"),
      Effect.withSpan("AlertSettingsRepository.removeWebhook"),
    );

    const sealedWebhook = Effect.gen(function* () {
      const rows = yield* db
        .select({
          ciphertext: alertSettings.webhookCiphertext,
          nonce: alertSettings.webhookNonce,
          keyVersion: alertSettings.webhookKeyVersion,
        })
        .from(alertSettings)
        .where(eq(alertSettings.id, rowId))
        .limit(1);
      const row = rows[0];
      if (
        row === undefined ||
        row.ciphertext === null ||
        row.nonce === null ||
        row.keyVersion === null
      ) {
        return Option.none<SealedWebhook>();
      }
      return Option.some<SealedWebhook>({
        ciphertext: row.ciphertext,
        nonce: row.nonce,
        keyVersion: row.keyVersion,
      });
    }).pipe(
      failAs("AlertSettingsRepository.sealedWebhook"),
      Effect.withSpan("AlertSettingsRepository.sealedWebhook"),
    );

    const replaceSealed = Effect.fn("AlertSettingsRepository.replaceSealed")(
      function* (read: SealedWebhook, next: SealedWebhook) {
        const rows = yield* db
          .update(alertSettings)
          .set({
            webhookCiphertext: next.ciphertext,
            webhookNonce: next.nonce,
            webhookKeyVersion: next.keyVersion,
          })
          .where(
            and(
              eq(alertSettings.id, rowId),
              eq(alertSettings.webhookKeyVersion, read.keyVersion),
              eq(alertSettings.webhookNonce, read.nonce),
              eq(alertSettings.webhookCiphertext, read.ciphertext),
            ),
          )
          .returning({ id: alertSettings.id });
        return rows.length > 0;
      },
      failAs("AlertSettingsRepository.replaceSealed"),
    );

    return AlertSettingsRepository.of({
      get,
      setMail,
      setWebhook,
      removeWebhook,
      sealedWebhook,
      replaceSealed,
    });
  }),
);
