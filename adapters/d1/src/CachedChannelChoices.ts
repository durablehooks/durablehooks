/**
 * `ChannelChoices` as the notifier reads it: through a cache that keeps a
 * choice it read for 30 seconds, so a notice does not cost a read of the
 * control database, and a channel changed in the control plane is used
 * within half a minute, with no deploy. The shape of `CachedOperatorList`
 * (`adapters/secrets-store`).
 *
 * The cache is the Worker's own, built once where the Worker is built, so
 * it lasts as long as the isolate. It keeps only finished answers: each
 * request that finds it stale reads the database itself, rather than wait
 * on another request's read, since workerd does not let one request finish
 * I/O that another started (docs/pitfalls.md, "A request never waits on work
 * another request started"). So an isolate may read more than once in 30
 * seconds; the bound on how stale the choice is still holds.
 *
 * "Nobody has chosen" is an answer like any other and is kept too. A read
 * that fails is never kept and never answered with the last choice: the
 * caller gets the failure, and the next read asks again. `readNow` always
 * asks the database, and keeps what it read; `choose` writes, and keeps
 * what it wrote.
 */
import { ChannelChoices } from "@durablehooks/notices/application/ChannelChoices";
import type { ChannelChoice } from "@durablehooks/notices/domain/SlackChannels";
import { Clock, Duration, Effect, Option, Ref } from "effect";

/** How long a choice that was read is kept. */
export const keptFor = Duration.seconds(30);

/** `ChannelChoices` over `underlying`, its reads kept for `keptFor`. */
export const make = (
  underlying: ChannelChoices["Service"],
): Effect.Effect<ChannelChoices["Service"]> =>
  Effect.gen(function* () {
    const kept = yield* Ref.make(
      Option.none<{
        readonly choice: Option.Option<ChannelChoice>;
        readonly until: number;
      }>(),
    );

    const keep = (choice: Option.Option<ChannelChoice>) =>
      Effect.flatMap(Clock.currentTimeMillis, (now) =>
        Ref.set(
          kept,
          Option.some({ choice, until: now + Duration.toMillis(keptFor) }),
        ),
      );

    const readNow = underlying.readNow.pipe(Effect.tap(keep));

    const read = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const current = yield* Ref.get(kept);
      if (Option.isSome(current) && now < current.value.until) {
        return current.value.choice;
      }
      return yield* readNow;
    });

    const choose = (choice: ChannelChoice) =>
      underlying
        .choose(choice)
        .pipe(
          Effect.tap((saved) =>
            saved ? keep(Option.some(choice)) : Effect.void,
          ),
        );

    return ChannelChoices.of({ read, readNow, choose });
  });
