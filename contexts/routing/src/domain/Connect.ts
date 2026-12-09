/**
 * Connecting: one source sent to one destination, added to routing as it
 * stands, without replacing it whole. What the dashboard's "paste your
 * app's URL, Connect" does, so a person and a config file applied by CI
 * each keep what the other did.
 *
 * It only ever adds. A destination not there yet is added with the URL
 * given; one already there is used as it is, and never changed: a URL or
 * sender (`via`) other than its own is refused (`DestinationExists`). A
 * connection already there changes nothing at all.
 */
import { Result, Schema } from "effect";
import { DestinationExists } from "../application/DestinationExists.ts";
import { DestinationNotFound } from "../application/DestinationNotFound.ts";
import { DestinationName, SourceName } from "./Names.ts";
import {
  Connection,
  Destination,
  DestinationUrl,
  RoutingDefinition,
} from "./RoutingDefinition.ts";

/** One source to send to one destination, and the destination if new. */
export const ConnectRequest = Schema.Struct({
  source: SourceName,
  destination: DestinationName,
  /** Needed for a destination not there yet; else its own, or absent. */
  url: Schema.optionalKey(DestinationUrl),
  /** For a destination not there yet: a machine running `dh listen` sends. */
  via: Schema.optionalKey(Schema.Literal("listen")),
});
export type ConnectRequest = typeof ConnectRequest.Type;

/** Routing once connected, and what connecting added to it. */
export interface Connected {
  readonly definition: RoutingDefinition;
  /** The destination, if it was added; `undefined` if it was there. */
  readonly destination: DestinationName | undefined;
  /** The connection, if it was added; `undefined` if it was there. */
  readonly connection: Connection | undefined;
}

const sender = (via: "listen" | undefined) =>
  via === "listen" ? "a machine running dh listen" : "the cloud";

/**
 * `definition` with `request`'s source connected to its destination, the
 * destination added if it is new; or why not.
 */
export const connect = (
  definition: RoutingDefinition,
  request: ConnectRequest,
): Result.Result<Connected, DestinationNotFound | DestinationExists> => {
  const name = request.destination;
  const existing = Object.hasOwn(definition.destinations, name)
    ? definition.destinations[name]
    : undefined;

  if (existing === undefined && request.url === undefined) {
    return Result.fail(new DestinationNotFound({ name }));
  }
  if (existing !== undefined && request.url !== undefined) {
    if (existing.url !== request.url) {
      return Result.fail(
        new DestinationExists({
          name,
          message: `Destination ${name} already sends to ${existing.url}. Use another name.`,
        }),
      );
    }
    if (existing.via !== request.via) {
      return Result.fail(
        new DestinationExists({
          name,
          message: `Destination ${name} is already sent from ${sender(existing.via)}. Use another name.`,
        }),
      );
    }
  }

  const connected = definition.connections.some(
    (connection) =>
      connection.source === request.source && connection.destination === name,
  );
  const destination =
    existing === undefined && request.url !== undefined
      ? new Destination({
          url: request.url,
          ...(request.via === undefined ? {} : { via: request.via }),
        })
      : undefined;
  const connection = connected
    ? undefined
    : new Connection({ source: request.source, destination: name });

  if (destination === undefined && connection === undefined) {
    return Result.succeed({
      definition,
      destination: undefined,
      connection: undefined,
    });
  }
  return Result.succeed({
    definition: new RoutingDefinition({
      destinations:
        destination === undefined
          ? definition.destinations
          : { ...definition.destinations, [name]: destination },
      connections:
        connection === undefined
          ? definition.connections
          : [...definition.connections, connection],
      ...(definition.sources === undefined
        ? {}
        : { sources: definition.sources }),
    }),
    destination: destination === undefined ? undefined : name,
    connection,
  });
};
