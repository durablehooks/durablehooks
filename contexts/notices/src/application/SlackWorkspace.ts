/**
 * The port the control plane reads the Slack app's workspace through:
 * which workspace and bot its token is (`identity`, Slack's `auth.test`),
 * and the channels it can see (`channels`, `conversations.list`), so an
 * operator chooses where notices go from a list rather than by typing an
 * ID. It never posts: that is `Slack`, the notifier's.
 *
 * It fails as `Slack` does: `SlackUnavailable` when Slack could not answer
 * now, `SlackRejected` when it refused (a token revoked, a scope the app
 * was not installed with). Neither carries the token.
 */
import { Context, type Effect } from "effect";
import type { ChannelListing, SlackIdentity } from "../domain/SlackChannels.ts";
import type { SlackRejected, SlackUnavailable } from "./Slack.ts";

export class SlackWorkspace extends Context.Service<
  SlackWorkspace,
  {
    readonly identity: Effect.Effect<
      SlackIdentity,
      SlackUnavailable | SlackRejected
    >;
    /** The channels the app can see, public and private, not archived. */
    readonly channels: Effect.Effect<
      ChannelListing,
      SlackUnavailable | SlackRejected
    >;
  }
>()("@durablehooks/notices/application/SlackWorkspace") {}
