/**
 * What each slug names, as the directory answers it, remembered by the
 * isolate so that most webhooks cost no query.
 *
 * A slug never comes to name a different environment, so a hit is kept for
 * minutes. A miss is kept briefly: long enough that a flood of guesses
 * costs one query each, short enough that a new environment takes webhooks
 * almost at once. A failure is not kept at all, so the next webhook asks
 * again. Time is the `Clock`'s, so tests move it.
 *
 * A slug does stop naming its environment when the environment is deleted.
 * The directory then has no row for it, but an isolate that remembered the
 * hit would keep sending webhooks to the deleted object, which refuses
 * them; so the Worker forgets the slug the moment the object says it is
 * gone, and an environment that later takes the slug is found.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import type { EnvironmentSlug } from "@durablehooks/tenancy/domain/EnvironmentSlug";
import { Cache, Duration, Effect, Exit, Option } from "effect";

/** How long a slug that names an environment is remembered. */
export const rememberHit = Duration.minutes(5);
/** How long a slug that names nothing is remembered. */
export const rememberMiss = Duration.seconds(10);

/** The most slugs one isolate remembers. */
const capacity = 10_000;

/**
 * Remembers `lookup`'s answers. `find` gives the environment a slug names,
 * if it names one; `forget` drops what is remembered of a slug, so the next
 * `find` asks the directory again.
 */
export const make = (
  lookup: (
    slug: EnvironmentSlug,
  ) => Effect.Effect<Option.Option<EnvironmentId>, PersistenceError>,
) =>
  Effect.map(
    Cache.makeWith(lookup, {
      capacity,
      timeToLive: (exit) =>
        Exit.isSuccess(exit)
          ? Option.isSome(exit.value)
            ? rememberHit
            : rememberMiss
          : Duration.zero,
    }),
    (cache) => ({
      find: (slug: EnvironmentSlug) => Cache.get(cache, slug),
      forget: (slug: EnvironmentSlug) => Cache.invalidate(cache, slug),
    }),
  );
