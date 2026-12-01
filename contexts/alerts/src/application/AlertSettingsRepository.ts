/**
 * The port that keeps an environment's alert settings: whether the
 * members are mailed, and the webhook, sealed (`Cipher`), with what is
 * shown in its place. One row per environment, in its own database.
 *
 * `replaceSealed` writes a webhook re-encrypted only over the sealed bytes
 * it was read with, so one set meanwhile is never overwritten by a
 * rotation: it answers whether it wrote.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type Effect, type Option } from "effect";
import type { AlertSettings, WebhookSummary } from "../domain/AlertSettings.ts";
import type { SealedWebhook } from "./Cipher.ts";

export class AlertSettingsRepository extends Context.Service<
  AlertSettingsRepository,
  {
    /** The settings, `AlertSettings.none` while nothing was chosen. */
    readonly get: Effect.Effect<AlertSettings, PersistenceError>;
    readonly setMail: (on: boolean) => Effect.Effect<void, PersistenceError>;
    readonly setWebhook: (
      sealed: SealedWebhook,
      summary: WebhookSummary,
    ) => Effect.Effect<void, PersistenceError>;
    readonly removeWebhook: Effect.Effect<void, PersistenceError>;
    /** The webhook as stored, sealed, if one is set. */
    readonly sealedWebhook: Effect.Effect<
      Option.Option<SealedWebhook>,
      PersistenceError
    >;
    /** Writes `next` only over `read`; answers whether it did. */
    readonly replaceSealed: (
      read: SealedWebhook,
      next: SealedWebhook,
    ) => Effect.Effect<boolean, PersistenceError>;
  }
>()("@durablehooks/alerts/application/AlertSettingsRepository") {}
