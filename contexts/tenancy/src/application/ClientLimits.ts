/**
 * The port to counts kept per client address, for what an entry point
 * limits by who is asking, as the sign-in system limits signing in: at
 * most `max` in a window, counted in the control database so a limit holds
 * across every isolate. The API limits inviting someone to a workspace
 * this way (`Invitations`), which is not one of the sign-in system's own
 * endpoints, so its limits do not reach it.
 *
 * One statement per question, so two requests at the same moment cannot
 * both take the last place in a window.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Duration, type Effect } from "effect";

export class ClientLimits extends Context.Service<
  ClientLimits,
  {
    /**
     * Counts one more under `key` at `at`, unless `max` were already
     * counted in the window under way, and says whether it was counted. A
     * window lasts `window` from the first count after the last one ended.
     */
    readonly take: (
      key: string,
      at: DateTime.Utc,
      limit: { readonly window: Duration.Duration; readonly max: number },
    ) => Effect.Effect<boolean, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/ClientLimits") {}
