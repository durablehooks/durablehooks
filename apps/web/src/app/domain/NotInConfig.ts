/**
 * What Connections marks **Not in config**: the destinations and
 * connections added here one at a time (routing's `added`) that a config
 * file does not have yet, so `dh apply` refuses the file until it does
 * (`RoutingAhead`).
 *
 * Only where there is a file to be behind: routing that holds something
 * not added here (a destination, a connection, a source's `verify`) came
 * from one. An environment built only in the dashboard has no file, and
 * nothing is marked.
 *
 * Each connection is said on its destination's row, so every line to add
 * is said once.
 *
 * Pure, so every case is a row in a table of tests.
 */
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";

interface Connection {
  readonly source: string;
  readonly destination: string;
}

export interface NotInConfig {
  /** Destinations added here, by name, in the order added. */
  readonly destinations: ReadonlyArray<string>;
  /** Connections added here, in the order added. */
  readonly connections: ReadonlyArray<Connection>;
}

/** Nothing to mark. */
export const none: NotInConfig = { destinations: [], connections: [] };

const same = (a: Connection) => (b: Connection) =>
  a.source === b.source && a.destination === b.destination;

/** What routing holds that the config file does not, or nothing. */
export const of = (applied: AppliedRouting): NotInConfig => {
  const { added, definition } = applied;
  const addedHere = new Set<string>(added.destinations);
  const fromFile =
    Object.keys(definition.destinations).some((name) => !addedHere.has(name)) ||
    definition.connections.some(
      (connection) => !added.connections.some(same(connection)),
    ) ||
    Object.keys(definition.sources ?? {}).some(
      (name) => !added.sources?.some((s) => s.name === name),
    );
  if (!fromFile) {
    return none;
  }
  return {
    destinations: added.destinations.filter((name) =>
      Object.hasOwn(definition.destinations, name),
    ),
    connections: added.connections.filter((connection) =>
      definition.connections.some(same(connection)),
    ),
  };
};

/** What a destination's row marks: itself, and the connections to it. */
export interface OfDestination {
  /** The destination was added here. */
  readonly destination: boolean;
  readonly connections: ReadonlyArray<Connection>;
}

/** What of it is said on `name`'s row; `null` when nothing is. */
export const ofDestination = (
  notInConfig: NotInConfig,
  name: string,
): OfDestination | null => {
  const destination = notInConfig.destinations.includes(name);
  const connections = notInConfig.connections.filter(
    (connection) => connection.destination === name,
  );
  return destination || connections.length > 0
    ? { destination, connections }
    : null;
};
