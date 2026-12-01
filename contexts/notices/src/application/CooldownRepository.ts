/**
 * The port to what has been said of each finding (`CooldownEntry`): the
 * table `notice_cooldowns` in the control database, which the notifier
 * alone reads and writes (`adapters/d1`). The rules of what to do with it
 * are in `Cooldown.ts`; this only keeps it.
 *
 * Each method is one statement: the control database holds no
 * transaction. Nothing here needs one, since every write can be repeated:
 * saying a finding again only moves when it was last said, and forgetting
 * a key twice forgets it once.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect } from "effect";
import type { CooldownEntry } from "../domain/Cooldown.ts";
import type { Check } from "../domain/Found.ts";

export class CooldownRepository extends Context.Service<
  CooldownRepository,
  {
    /** Every entry. There are few: one per thing found and not yet forgotten. */
    readonly list: Effect.Effect<
      ReadonlyArray<CooldownEntry>,
      PersistenceError
    >;

    /**
     * Records that a finding was said at `at`: a new entry first said then,
     * or an entry already there last said then, keeping when it was first.
     */
    readonly said: (input: {
      readonly key: string;
      readonly check: Check;
      readonly at: DateTime.Utc;
    }) => Effect.Effect<void, PersistenceError>;

    /** Removes the entries with these keys; a key with none is passed over. */
    readonly forget: (
      keys: ReadonlyArray<string>,
    ) => Effect.Effect<void, PersistenceError>;
  }
>()("@durablehooks/notices/application/CooldownRepository") {}
