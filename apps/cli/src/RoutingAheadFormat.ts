/**
 * What `dh apply` says when routing is ahead of the config file
 * (`RoutingAhead`): a destination or a connection was added one at a time,
 * in the dashboard or through the API, since a file was last applied, and
 * the file leaves it out. Applying it would remove them, so nothing is
 * applied. It says so, then the exact lines to add to the file, written as
 * a config file writes them, then the other way: `dh apply --force`.
 */
import type { RoutingAhead } from "@durablehooks/routing/application/RoutingAhead";
import { defaultPath } from "./ConfigFile.ts";

const identifier = /^[A-Za-z_$][\w$]*$/;

/** A destination's name as a key of `destinations`: quoted only if needed. */
const key = (name: string) =>
  identifier.test(name) ? name : JSON.stringify(name);

/** A destination's entry in `destinations`, as a config file writes it. */
export const destinationLine = (
  destination: RoutingAhead["destinations"][number],
): string =>
  `    ${key(destination.name)}: { url: ${JSON.stringify(destination.url)}${destination.events ? ", events: " + JSON.stringify(destination.events) : ""}${
    destination.via === "listen" ? `, via: "listen"` : ""
  } },`;

/** A connection's entry in `connections`, as a config file writes it. */
export const connectionLine = (
  connection: RoutingAhead["connections"][number],
): string =>
  `    { source: ${JSON.stringify(connection.source)}, destination: ${JSON.stringify(connection.destination)} },`;

/** A path as a shell takes it: quoted unless it is a plain word. */
const quoted = (path: string) =>
  /^[\w./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`;

/** Said whole, for the config file at `path`. */
export const said = (
  ahead: Pick<RoutingAhead, "sources" | "destinations" | "connections">,
  path: string,
): string =>
  [
    `Routing refused (unchanged): ${path} leaves out what was added since it was last applied.`,
    ...(ahead.sources?.length
      ? [
          "Add to sources:",
          ...ahead.sources.map(
            (s) =>
              `    ${key(s.name)}: { verify: ${JSON.stringify(s.verify)} },`,
          ),
        ]
      : []),
    ...(ahead.destinations.length === 0
      ? []
      : [`Add to destinations:`, ...ahead.destinations.map(destinationLine)]),
    ...(ahead.connections.length === 0
      ? []
      : [`Add to connections:`, ...ahead.connections.map(connectionLine)]),
    `Or replace routing, removing them: dh apply${
      path === defaultPath ? "" : ` -c ${quoted(path)}`
    } --force`,
  ].join("\n");
