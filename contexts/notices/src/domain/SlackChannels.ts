/**
 * Which Slack channels notices are posted to, as an operator chose them in
 * the control plane (docs/notices.md, "Channels and settings"), and the
 * rules a choice is checked by.
 *
 * The choice is the service's own setting, kept in the control database,
 * so a channel is changed without a deploy. It names each channel by its
 * ID, which stays the same when the channel is renamed, and keeps the name
 * it had when it was chosen, for the control plane and the Log to show.
 * Usage and alerts default to growth. Deploys are silent unless routed.
 *
 * Slack is asked for the channels the app can see (`ListedChannel`) when
 * the choice is shown and again when selecting a destination. Turning off
 * only Deploys keeps the other choices as saved. A channel is taken only
 * if it is among them and the app is a member of it, since the app posts
 * only where it was invited (`/invite`). Archived channels are never
 * listed, so an archived one is not found.
 */
import { Schema } from "effect";
import type { Channel } from "./Channel.ts";

/**
 * A Slack channel's ID: `C…`, or `G…` for a private channel made before
 * Slack gave those `C` too.
 */
export const SlackChannelId = Schema.String.check(
  Schema.isPattern(/^[CG][A-Z0-9]{8,}$/, {
    message: "Expected a Slack channel's ID, such as C0123456789",
  }),
);
export type SlackChannelId = typeof SlackChannelId.Type;

/** A channel as it was chosen: its ID, and its name then. */
export class ChosenChannel extends Schema.Class<ChosenChannel>(
  "@durablehooks/notices/ChosenChannel",
)({
  id: SlackChannelId,
  /** Its name when it was chosen, without `#`; Slack may have renamed it since. */
  name: Schema.String,
}) {}

/** The channels notices are posted to, and who chose them when. */
export class ChannelChoice extends Schema.Class<ChannelChoice>(
  "@durablehooks/notices/ChannelChoice",
)({
  revision: Schema.Int,
  growth: ChosenChannel,
  /** Alerts' own channel, or null: then alerts go to the growth channel. */
  alerts: Schema.NullOr(ChosenChannel),
  usage: Schema.NullOr(ChosenChannel),
  deploys: Schema.NullOr(ChosenChannel),
  at: Schema.DateTimeUtc,
  /** The address of the operator who chose them. */
  by: Schema.String,
}) {}

/** Only the destinations, without the time and operator recorded on save. */
export type Destinations = Pick<ChannelChoice, Channel>;

/** The Slack channel ID a channel's notices are posted to under a choice. */
export const channelIdOf = (
  choice: ChannelChoice,
  channel: Channel,
): string | null =>
  channel === "deploys"
    ? (choice.deploys?.id ?? null)
    : (choice[channel] ?? choice.growth).id;

/**
 * The action an operator's choice is recorded as in the operator log. The
 * notifier reads that action's notice with the choice as it is now, not as
 * it was cached, so the notice that a choice was made is the first posted
 * where it says (`Announcer`).
 */
export const chooseAction = "slack.channels";

/** A channel the app can see, as Slack lists it. */
export class ListedChannel extends Schema.Class<ListedChannel>(
  "@durablehooks/notices/ListedChannel",
)({
  id: Schema.String,
  name: Schema.String,
  private: Schema.Boolean,
  /** Whether the app is in it, and so may post there. */
  member: Schema.Boolean,
}) {}

/**
 * The channels Slack listed, by name. `complete` is false when there were
 * more than are read (`maxListed` in the adapter): a channel not among
 * them may still exist.
 */
export class ChannelListing extends Schema.Class<ChannelListing>(
  "@durablehooks/notices/ChannelListing",
)({
  channels: Schema.Array(ListedChannel),
  complete: Schema.Boolean,
}) {}

/** Which workspace, and which bot, the app's token is: Slack's `auth.test`. */
export class SlackIdentity extends Schema.Class<SlackIdentity>(
  "@durablehooks/notices/SlackIdentity",
)({
  /** The workspace's name. */
  team: Schema.String,
  teamId: Schema.String,
  /** The workspace's address, such as `https://example.slack.com/`. */
  url: Schema.NullOr(Schema.String),
  /** The bot user's name. */
  bot: Schema.String,
  botId: Schema.NullOr(Schema.String),
}) {}

/**
 * Why a channel asked for cannot be chosen: Slack did not list it (it does
 * not exist, is archived, or is private and the app is not in it), or the
 * app is not in it.
 */
export const RefusalReason = Schema.Literals(["not-found", "not-a-member"]);
export type RefusalReason = typeof RefusalReason.Type;

/** A channel asked for that cannot be chosen, and why. */
export interface Refusal {
  readonly channel: Channel;
  readonly id: string;
  readonly reason: RefusalReason;
  /** Its name, when Slack listed it. */
  readonly name: string | null;
}

/** Submit all four destinations. Use null to clear an optional route. */
export interface Asked {
  readonly growth: string;
  readonly alerts: string | null;
  readonly usage: string | null;
  readonly deploys: string | null;
}

/**
 * Stopping deploys alone introduces no new audience. Keep all other IDs
 * and names from the saved revision, even if Slack no longer lists them.
 * Any other change must go through the full membership check.
 */
export const stopDeploysOnly = (
  current: ChannelChoice | null,
  asked: Asked,
): (Destinations & { readonly _tag: "Chosen" }) | null => {
  if (
    current === null ||
    current.deploys === null ||
    asked.deploys !== null ||
    asked.growth !== current.growth.id ||
    asked.alerts !== (current.alerts?.id ?? null) ||
    asked.usage !== (current.usage?.id ?? null)
  )
    return null;
  return {
    _tag: "Chosen",
    growth: current.growth,
    alerts: current.alerts,
    usage: current.usage,
    deploys: null,
  };
};

/**
 * Checks what was asked for against what Slack listed: the choice, or
 * every channel that cannot be chosen and why.
 */
export const check = (
  listing: ChannelListing,
  asked: Asked,
):
  | (Destinations & { readonly _tag: "Chosen" })
  | { readonly _tag: "Refused"; readonly refusals: ReadonlyArray<Refusal> } => {
  const byId = new Map(listing.channels.map((each) => [each.id, each]));
  const refusals: Array<Refusal> = [];
  const take = (channel: Channel, id: string): ChosenChannel | null => {
    const listed = byId.get(id);
    if (listed === undefined) {
      refusals.push({ channel, id, reason: "not-found", name: null });
      return null;
    }
    if (!listed.member) {
      refusals.push({
        channel,
        id,
        reason: "not-a-member",
        name: listed.name,
      });
      return null;
    }
    return new ChosenChannel({ id: listed.id, name: listed.name });
  };
  const growth = take("growth", asked.growth);
  const alerts = asked.alerts === null ? null : take("alerts", asked.alerts);
  const usage = asked.usage === null ? null : take("usage", asked.usage);
  const deploys =
    asked.deploys === null ? null : take("deploys", asked.deploys);
  return growth === null || refusals.length > 0
    ? { _tag: "Refused", refusals }
    : { _tag: "Chosen", growth, alerts, usage, deploys };
};

/** A refusal in a sentence, naming the channel and what to do. */
export const refusalWords = (refusal: Refusal): string => {
  const which =
    refusal.channel === "growth" ? "The default" : `The ${refusal.channel}`;
  return refusal.reason === "not-found"
    ? `${which} channel ${refusal.id} is not one the app can see: it does not exist, is archived, or is private and the app is not in it.`
    : `${which} channel #${refusal.name ?? refusal.id} does not have the app in it: invite the app to #${refusal.name ?? refusal.id} first (/invite @Durablehooks).`;
};

/** The longest label the operator log keeps for a target. */
const maxLabel = 128;

/**
 * What the operator log keeps as the choice's target's label: the names
 * chosen, cut to what the log keeps.
 */
export const choiceLabel = (
  choice: Destinations & { readonly revision: number },
): string => {
  const label = [
    `v${choice.revision} #${choice.growth.name}`,
    choice.alerts === null
      ? "alerts there too"
      : `alerts to #${choice.alerts.name}`,
    choice.usage === null
      ? "usage there too"
      : `usage to #${choice.usage.name}`,
    choice.deploys === null
      ? "deploys off"
      : `deploys to #${choice.deploys.name}`,
  ].join(", ");
  return label.length <= maxLabel ? label : `${label.slice(0, maxLabel - 1)}…`;
};
