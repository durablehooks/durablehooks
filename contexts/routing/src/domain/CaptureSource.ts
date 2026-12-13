/**
 * The source a developer can post to before anything is set up: a name
 * routing gives no meaning to, so a webhook sent there is stored and shown
 * and goes nowhere. The dashboard's Webhooks screen and `dh inbox` both
 * offer it, from the same routing, so they always agree.
 *
 * It is `inbox`, or `inbox-2`, `inbox-3` and so on when routing already
 * says something of the name: a source connected to a destination would
 * forward what is captured, and one routing verifies would hold or check
 * it, so neither is offered as a place to capture. It is read off routing
 * alone, never off what has arrived, so it stays the same while routing
 * does, before and after the first webhook. Nothing is written: ingest
 * stores a request at any well-formed source name already, and the name
 * becomes a source only when someone connects it.
 */
import type { RoutingDefinition } from "./RoutingDefinition.ts";
import { SourceName } from "./Names.ts";

/** The first name offered. */
export const first = "inbox";

/** The names routing gives a meaning to: connected or said something of. */
export const takenIn = (definition: RoutingDefinition): ReadonlySet<string> =>
  new Set([
    ...Object.keys(definition.sources ?? {}),
    ...definition.connections.map((connection) => connection.source),
  ]);

/** The n-th name in order: `inbox`, then `inbox-2`, `inbox-3`. */
const nth = (n: number): string => (n === 1 ? first : `${first}-${n}`);

/**
 * The first of `inbox`, `inbox-2`, ... that routing gives no meaning to.
 * There are only so many names in a definition, so one is always found.
 */
export const suggest = (definition: RoutingDefinition): SourceName => {
  const taken = takenIn(definition);
  let n = 1;
  while (taken.has(nth(n))) n += 1;
  return SourceName.make(nth(n));
};

/**
 * The URL to capture with, from where the environment's webhooks are sent
 * (`<ingest origin>/in/<address>`, as the API and the directory say it).
 */
export const urlOf = (base: string, source: SourceName): string =>
  `${base.replace(/\/+$/, "")}/${source}`;
