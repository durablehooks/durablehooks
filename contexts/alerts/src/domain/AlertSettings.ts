/**
 * Who an environment's alerts go to, as the people managing it chose:
 * the workspace's members by mail, a webhook, both or neither. Never the
 * webhook's address: only what is shown in its place, and who set it when.
 *
 * Neither is the default: an environment alerts nobody until someone says
 * who. Whether mail can be sent at all (a deployment that sends mail, with
 * sign-in on, so that there are members) is the API's to say; `mail` here
 * is only what was chosen.
 */
import { Schema } from "effect";
import { WebhookShown } from "./WebhookUrl.ts";

/** A way an alert leaves: by mail, or posted to the webhook. */
export const Channel = Schema.Literals(["mail", "webhook"]);
export type Channel = typeof Channel.Type;

/** A webhook that is set, as it is shown: never its address. */
export const WebhookSummary = Schema.Struct({
  ...WebhookShown.fields,
  setAt: Schema.DateTimeUtc,
  /** Who set it: a label of the caller, as a secret's setter is labelled. */
  setBy: Schema.String,
});
export type WebhookSummary = typeof WebhookSummary.Type;

export class AlertSettings extends Schema.Class<AlertSettings>(
  "@durablehooks/alerts/AlertSettings",
)({
  /** Whether the workspace's members are mailed. */
  mail: Schema.Boolean,
  /** The webhook alerts are posted to, or `null`. */
  webhook: Schema.NullOr(WebhookSummary),
}) {
  /** Nobody is told: what an environment starts with. */
  static readonly none = new AlertSettings({ mail: false, webhook: null });

  /** The ways an alert leaves, as chosen now. */
  get channels(): ReadonlyArray<Channel> {
    return [
      ...(this.mail ? (["mail"] as const) : []),
      ...(this.webhook === null ? [] : (["webhook"] as const)),
    ];
  }
}
