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
 *
 * With `verify`, a source not in routing yet is added enforcing that
 * preset in the same write as its route, so it is never open first. A
 * source already there must already enforce that same preset: one routed
 * unchecked, with another preset or in report mode is refused
 * (`SourceExists`) rather than changed. `exclusive` (a provider registering
 * its own hook) refuses any source already there.
 */
import { Result, Schema } from "effect";
import { SourceExists } from "../application/SourceExists.ts";
import { DestinationExists } from "../application/DestinationExists.ts";
import { DestinationNotFound } from "../application/DestinationNotFound.ts";
import { matchesPreset } from "./Added.ts";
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
  /** Add verification in the same write as the first route. */
  verify: Schema.optionalKey(Schema.NonEmptyString),
  /** Only the winner of a new source reservation may register an external hook. */
  exclusive: Schema.optionalKey(Schema.Boolean),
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
  readonly verification?: {
    readonly name: SourceName;
    readonly verify: string;
  };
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
): Result.Result<
  Connected,
  DestinationNotFound | DestinationExists | SourceExists
> => {
  const { source, verify } = request;
  const known =
    Object.hasOwn(definition.sources ?? {}, source) ||
    definition.connections.some((c) => c.source === source);
  if (
    verify !== undefined &&
    known &&
    (request.exclusive ||
      !matchesPreset(definition.sources?.[source]?.verify, verify))
  ) {
    return Result.fail(
      new SourceExists({
        message: request.exclusive
          ? "Source already in use. Choose a new source name or connect the existing source."
          : `This source does not enforce ${verify} verification. Choose a new source name or update the existing source's signing method in your routing configuration.`,
      }),
    );
  }
  const name = request.destination;
  if (name.includes("."))
    return Result.fail(
      new DestinationExists({
        name,
        message: "Choose an incoming destination without a dot.",
      }),
    );
  const existing = Object.hasOwn(definition.destinations, name)
    ? definition.destinations[name]
    : undefined;

  if (existing === undefined && request.url === undefined) {
    return Result.fail(new DestinationNotFound({ name }));
  }
  if (
    existing !== undefined &&
    (request.url !== undefined || request.via !== undefined)
  ) {
    if (request.url !== undefined && existing.url !== request.url) {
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
    ...(verify !== undefined && !known
      ? { verification: { name: source, verify } }
      : {}),
    definition: new RoutingDefinition({
      destinations:
        destination === undefined
          ? definition.destinations
          : { ...definition.destinations, [name]: destination },
      connections:
        connection === undefined
          ? definition.connections
          : [...definition.connections, connection],
      ...(verify !== undefined && !known
        ? { sources: { ...definition.sources, [source]: { verify } } }
        : definition.sources === undefined
          ? {}
          : { sources: definition.sources }),
    }),
    destination: destination === undefined ? undefined : name,
    connection,
  });
};
