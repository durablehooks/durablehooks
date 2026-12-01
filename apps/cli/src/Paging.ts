/**
 * The flags a list command pages and narrows with, the same on
 * `dh requests list` and `dh deliveries list`: `--limit`, `--before` the
 * last identifier shown, and `--since`. And the line a page ends with when
 * there is more, which says the `--before` to give.
 */
import { defaultPageSize } from "@durablehooks/api/Api";
import { maxPageSize } from "@durablehooks/delivery/application/PageSize";
import { DateTime, type Duration, Effect, Option, type Schema } from "effect";
import { Flag } from "effect/cli";
import { Ago } from "./Ago.ts";

export const limit = Flag.Int("limit").pipe(
  Flag.withDescription(
    `How many to show (default ${defaultPageSize}, max ${maxPageSize})`,
  ),
  Flag.withDefault(defaultPageSize),
);

/** `--before`, for a list of what `noun` names, with identifiers `schema`. */
export const before = <A extends string>(
  noun: string,
  schema: Schema.Codec<A, string>,
) =>
  Flag.String("before").pipe(
    Flag.withDescription(`Show ${noun} older than this ID`),
    Flag.withSchema(schema),
    Flag.optional,
  );

/** How far back a list goes, as `--since 24h`. */
export const since = Flag.String("since").pipe(
  Flag.withDescription("Show only the last so long, such as 90m, 24h or 7d"),
  Flag.withSchema(Ago),
  Flag.optional,
);

/** The moment `--since` names, counted back from now. */
export const sinceTime = Effect.fnUntraced(function* (
  ago: Option.Option<Duration.Duration>,
) {
  if (Option.isNone(ago)) {
    return undefined;
  }
  return DateTime.subtractDuration(yield* DateTime.now, ago.value);
});

/** A page's lines for a person: one per item, then where more begins. */
export const lines = <A>(
  page: { readonly items: ReadonlyArray<A>; readonly next: string | null },
  line: (item: A) => string,
  none: string,
): string => {
  if (page.items.length === 0) {
    return none;
  }
  const shown = page.items.map(line);
  return page.next === null
    ? shown.join("\n")
    : [...shown, "", `More: --before ${page.next}`].join("\n");
};
