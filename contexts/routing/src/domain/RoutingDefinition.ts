/**
 * An environment's routing, whole: every destination and every connection.
 *
 * It is one value on purpose. Routing is applied as a document, the way a
 * config file states it, and replaced as a document, so an environment is
 * never left half-way between two versions of its routing.
 */
import { Schema } from "effect";
import { DestinationName, SourceName } from "./Names.ts";

/** An http or https URL a webhook can be sent to. */
export const DestinationUrl = Schema.String.check(
  Schema.makeFilter(
    (text) => {
      if (!URL.canParse(text)) {
        return false;
      }
      const { protocol } = new URL(text);
      return protocol === "http:" || protocol === "https:";
    },
    { expected: "an http or https URL" },
  ),
).pipe(Schema.brand("DestinationUrl"));
export type DestinationUrl = typeof DestinationUrl.Type;

/** The longest a destination may be given to answer, in seconds. */
export const maxTimeoutSeconds = 30;

/** How long a destination is given to answer when it does not say. */
export const defaultTimeoutSeconds = maxTimeoutSeconds;

const timeoutExpected = `a whole number of seconds from 1 to ${maxTimeoutSeconds}`;

/**
 * How long a destination is given to answer a delivery: a whole number of
 * seconds from 1 to 30. Seconds as a plain number, so a config file and the
 * JSON API state it the same way. The limit is the delivery's: a dispatcher
 * holds a delivery for 90 seconds, and must have sent and reported well
 * within that.
 */
export const TimeoutSeconds = Schema.Number.check(
  // Both checks say the same, so a fraction and a number out of range are
  // refused in the same words.
  Schema.isInt({ expected: timeoutExpected }),
  Schema.isBetween(
    { minimum: 1, maximum: maxTimeoutSeconds },
    { expected: timeoutExpected },
  ),
);

/**
 * Who sends a destination's webhooks:
 *
 * - `dispatch`: the dispatcher, from Cloudflare.
 * - `listen`: whichever machine is running `dh listen` for the environment,
 *   from where it is. The URL is then an address on that machine.
 */
export const Via = Schema.Literals(["dispatch", "listen"]);
export type Via = typeof Via.Type;

export class Destination extends Schema.Class<Destination>(
  "@durablehooks/routing/Destination",
)({
  url: DestinationUrl,
  /** Absent: `defaultTimeoutSeconds`. */
  timeoutSeconds: Schema.optionalKey(TimeoutSeconds),
  /**
   * Absent: the dispatcher sends it. A file only ever names the exception,
   * so routing stored before the key existed reads as it did.
   */
  via: Schema.optionalKey(Schema.Literal("listen")),
}) {}

/** Webhooks from `source` are sent to `destination`. */
export class Connection extends Schema.Class<Connection>(
  "@durablehooks/routing/Connection",
)({
  source: SourceName,
  destination: DestinationName,
}) {}

/**
 * One place a webhook is to be sent: a destination by name, its URL, how
 * long it is given to answer, and who sends it.
 */
export interface Target {
  readonly destination: DestinationName;
  readonly url: DestinationUrl;
  readonly timeoutSeconds: number;
  readonly via: Via;
}

const RoutingFields = Schema.Struct({
  // Keyed by plain strings and checked below. A record keyed by the branded
  // name would silently drop an entry whose name is malformed, and a
  // destination that quietly disappears is worse than an error.
  destinations: Schema.Record(Schema.String, Destination),
  connections: Schema.Array(Connection),
});

const isDestinationName = Schema.is(DestinationName);

/**
 * Every destination has a well-formed name, every connection names a
 * destination that exists, and no connection is repeated.
 */
const consistent = Schema.makeFilter((routing: typeof RoutingFields.Type) => {
  for (const name of Object.keys(routing.destinations)) {
    if (!isDestinationName(name)) {
      return `destination "${name}": a name is lower-case letters, digits, - or _, at most 63 characters`;
    }
  }
  const seen = new Set<string>();
  for (const connection of routing.connections) {
    if (!Object.hasOwn(routing.destinations, connection.destination)) {
      return `connection ${connection.source} -> ${connection.destination}: there is no destination "${connection.destination}"`;
    }
    const key = `${connection.source} -> ${connection.destination}`;
    if (seen.has(key)) {
      return `connection ${key} is listed twice`;
    }
    seen.add(key);
  }
  return true;
});

export class RoutingDefinition extends Schema.Class<RoutingDefinition>(
  "@durablehooks/routing/RoutingDefinition",
)(RoutingFields.check(consistent)) {
  /** Routing that sends nothing anywhere: what a new environment has. */
  static readonly empty = new RoutingDefinition({
    destinations: {},
    connections: [],
  });

  /**
   * Where the destination of this name sends a webhook, with the defaults
   * filled in, or `undefined` if there is no such destination. The one
   * reading of a destination, for a webhook received and for a delivery
   * already made alike.
   */
  target(name: DestinationName): Target | undefined {
    if (!Object.hasOwn(this.destinations, name)) {
      return undefined;
    }
    const destination = this.destinations[name];
    if (destination === undefined) {
      return undefined;
    }
    return {
      destination: name,
      url: destination.url,
      timeoutSeconds: destination.timeoutSeconds ?? defaultTimeoutSeconds,
      via: destination.via ?? "dispatch",
    };
  }

  /** Where a webhook from this source is to be sent. Empty when nowhere. */
  targetsFor(source: SourceName): ReadonlyArray<Target> {
    return this.connections.flatMap((connection) => {
      if (connection.source !== source) {
        return [];
      }
      const target = this.target(connection.destination);
      return target === undefined ? [] : [target];
    });
  }
}
