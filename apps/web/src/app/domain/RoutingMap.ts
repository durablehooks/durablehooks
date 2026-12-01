/**
 * Where webhooks go, as the top of Connections draws it: each source
 * routing names, and the destinations its webhooks are delivered to. No
 * addresses: those are in the Sources and Destinations rows below, and
 * the map is only which goes where, so it reads at a glance.
 *
 * A source is in the map when a connection names it or `sources` says
 * something of it; one only seen (posted to, not in routing) is listed
 * under Sources, not here, since routing sends it nowhere. Sorted by
 * name, as the Sources list is, so a row is found in both at once.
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

/** The destinations no source is connected to: nothing is sent there. */
export const unconnected = (
  definition: RoutingDefinition,
): ReadonlyArray<string> => {
  const sent = new Set<string>(
    definition.connections.map((connection) => connection.destination),
  );
  return Object.keys(definition.destinations)
    .filter((name) => !sent.has(name))
    .sort();
};

/** The line under the map that names them. */
export const unconnectedText = (names: ReadonlyArray<string>): string =>
  names.length === 1
    ? `Nothing is sent to ${names[0]}: no source is connected to it.`
    : `Nothing is sent to ${names.slice(0, -1).join(", ")} or ${names.at(-1)}: no source is connected to them.`;
