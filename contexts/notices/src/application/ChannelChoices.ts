/**
 * The port to the channels an operator chose for notices (`ChannelChoice`):
 * kept in the control database, `notice_channels` (`adapters/d1`), written
 * by the admin Worker when an operator chooses and read by the notifier
 * for every notice it posts.
 *
 * Two reads, because the notifier keeps what it read for a while
 * (`CachedChannelChoices`): `read` may answer what was read up to that
 * long ago, and `readNow` always asks the database, for the notice that
 * says a choice was just made, which must go where the choice says.
 *
 * Each method is one statement: the control database holds no
 * transaction. A failure is a `PersistenceError`; the notifier tries the
 * notice again on it, since the database may be back soon.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type Effect, type Option } from "effect";
import type { ChannelChoice } from "../domain/SlackChannels.ts";

export class ChannelChoices extends Context.Service<
  ChannelChoices,
  {
    /** The choice, or `None` when nobody has chosen yet; perhaps a little old. */
    readonly read: Effect.Effect<
      Option.Option<ChannelChoice>,
      PersistenceError
    >;
    /** The choice as the database has it now. */
    readonly readNow: Effect.Effect<
      Option.Option<ChannelChoice>,
      PersistenceError
    >;
    /** Appends the next revision. False if the editor needs to reload. */
    readonly choose: (
      choice: ChannelChoice,
    ) => Effect.Effect<boolean, PersistenceError>;
  }
>()("@durablehooks/notices/application/ChannelChoices") {}
