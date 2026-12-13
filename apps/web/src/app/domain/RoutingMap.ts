/**
 * Where webhooks go, as the top of Connections draws it: each source
 * routing names on one side, each destination on the other, and a line
 * for every connection between them.
 *
 * A source is in the map when a connection names it or `sources` says
 * something of it, sorted by name, as the Sources table is. A few of the
 * sources only seen (posted to, not in routing) are drawn after them, set
 * apart, the busiest first (`unroutedShown`): routing sends them nowhere,
 * and the map is where that shows. The destinations are in the order the
 * sources first reach them, so the lines cross as little as they can,
 * then the ones nothing reaches.
 *
 * The lines are hidden from a screen reader, so the map is also said in
 * words for one (`routesText`, `unconnectedText`); on screen the lines,
 * and a destination's badge, say it.
 *
 * Pure, so every case is a row in a table.
 */
import type { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";

/** One destination a source is delivered to. */
export interface MapDestination {
  readonly name: string;
  /** Sent by the machine running `dh listen`, not from the cloud. */
  readonly listen: boolean;
}

/** One source, and where it goes: none, sent nowhere. */
export interface MapRow {
  readonly source: string;
  readonly destinations: ReadonlyArray<MapDestination>;
}

export const mapOf = (definition: RoutingDefinition): ReadonlyArray<MapRow> => {
  const bySource = new Map<string, Array<string>>();
  for (const name of Object.keys(definition.sources ?? {})) {
    bySource.set(name, []);
  }
  for (const connection of definition.connections) {
    const destinations = bySource.get(connection.source) ?? [];
    if (!destinations.includes(connection.destination)) {
      destinations.push(connection.destination);
    }
    bySource.set(connection.source, destinations);
  }
  return [...bySource]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([source, destinations]) => ({
      source,
      destinations: destinations.map((name) => ({
        name,
        listen: definition.destinations[name]?.via === "listen",
      })),
    }));
};

/**
 * The sources routing names, in `sources` or a connection: what the map
 * draws on its left. Whether a source is in routing is read from here
 * wherever the map is beside it, not from the sources' overview, which is
 * read apart and may be older than the routing the map is drawn from.
 */
export const routedOf = (definition: RoutingDefinition): ReadonlySet<string> =>
  new Set(mapOf(definition).map((row) => row.source));

/** The destinations no source is connected to: nothing is sent there. */
export const unconnected = (
  definition: RoutingDefinition,
): ReadonlyArray<string> => {
  const sent = new Set<string>(
    definition.connections.map((connection) => connection.destination),
  );
  return Object.keys(definition.destinations)
    .filter((name) => !sent.has(name) && !definition.destinations[name]?.events)
    .sort();
};

/** The words that name them, for a screen reader. */
export const unconnectedText = (names: ReadonlyArray<string>): string =>
  names.length === 1
    ? `Nothing is sent to ${names[0]}: no source is connected to it.`
    : `Nothing is sent to ${names.slice(0, -1).join(", ")} or ${names.at(-1)}: no source is connected to them.`;

/** How many sources routing does not name the map draws: the rest are in the Sources table. */
export const unroutedShown = 3;

/**
 * The sources routing does not name that the map draws, of those the
 * sources' overview lists (`inRouting` false): the busiest first, by what
 * each received, and by name among equals. The overview lists its sources
 * by name, so its first few are not the busiest.
 */
export const unroutedOf = (
  listed: ReadonlyArray<{
    readonly name: string;
    readonly inRouting: boolean;
    readonly counts: { readonly received: number };
  }>,
): ReadonlyArray<string> =>
  listed
    .filter((source) => !source.inRouting)
    .sort(
      (a, b) =>
        b.counts.received - a.counts.received || a.name.localeCompare(b.name),
    )
    .slice(0, unroutedShown)
    .map((source) => source.name);

/**
 * The destinations down the map's other side: in the order the rows reach
 * them, then the ones none reaches, by name.
 */
export const destinationsOf = (
  definition: RoutingDefinition,
  rows: ReadonlyArray<MapRow>,
): ReadonlyArray<MapDestination> => {
  const reached = rows.flatMap((row) =>
    row.destinations.map((each) => each.name),
  );
  return [...new Set(reached), ...unconnected(definition)].map((name) => ({
    name,
    listen: definition.destinations[name]?.via === "listen",
  }));
};

/** Names in a sentence: `a`, `a and b`, `a, b and c`. */
const listed = (names: ReadonlyArray<string>): string =>
  names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** The map in words: `stripe goes to billing and app; github goes to app.` */
export const routesText = (rows: ReadonlyArray<MapRow>): string =>
  rows.length === 0
    ? ""
    : `${rows
        .map((row) =>
          row.destinations.length === 0
            ? `${row.source} goes nowhere`
            : `${row.source} goes to ${listed(row.destinations.map((each) => each.name))}`,
        )
        .join("; ")}.`;
