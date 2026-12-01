/**
 * An environment's alerts as the API says them (docs/definition.md,
 * "Alerts"): who is told when one of its issues opens and is resolved,
 * and whether this deployment can mail them at all. Never the webhook's
 * address: once set, it is shown by its host and last four only, as a
 * provider's secret is.
 *
 * Mail is offered only where the deployment sends mail and there are
 * members to mail: with sign-in off there are none (`mailOffered`). A
 * request to turn it on where it is not offered is `MailNotOffered`.
 */
import { WebhookSummary } from "@durablehooks/alerts/domain/AlertSettings";
import { maxLength } from "@durablehooks/alerts/domain/WebhookUrl";
import { Schema } from "effect";

/** Whether mail can be chosen here, and if not, why not. */
export const MailOffered = Schema.Literals(["yes", "mail-off", "sign-in-off"]);
export type MailOffered = typeof MailOffered.Type;

export class AlertsView extends Schema.Class<AlertsView>(
  "@durablehooks/api/AlertsView",
)({
  /** Whether the workspace's members are mailed. */
  mail: Schema.Boolean,
  mailOffered: MailOffered,
  /** The webhook alerts are posted to, by its host and last four; or `null`. */
  webhook: Schema.NullOr(WebhookSummary),
}) {}

/** A webhook's address, as it is given: `Redacted` from the start. */
export const WebhookUrlText = Schema.Redacted(
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(maxLength)),
);

/**
 * A change: mail on or off, a webhook set (`webhookUrl`) or removed
 * (`null`). What is left out is left as it is.
 */
export const AlertsChange = Schema.Struct({
  mail: Schema.optional(Schema.Boolean),
  webhookUrl: Schema.optional(Schema.NullOr(WebhookUrlText)),
});
export type AlertsChange = typeof AlertsChange.Type;

/** Mail was asked for where this deployment does not offer it. */
export class MailNotOffered extends Schema.TaggedError<MailNotOffered>()(
  "MailNotOffered",
  { message: Schema.String },
) {}
