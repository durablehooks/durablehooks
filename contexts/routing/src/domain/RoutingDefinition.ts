/**
 * An environment's routing, whole: every destination and every connection,
 * and what is said of a source beyond where it goes (`sources`).
 *
 * It is one value on purpose. Routing is applied as a document, the way a
 * config file states it, and replaced as a document, so an environment is
 * never left half-way between two versions of its routing.
 *
 * A source needs no declaring: a connection may name one `sources` does
 * not, and `sources` may name one no connection does. What a source says
 * of how it is verified (`verify`) is kept here exactly as it was written,
 * as JSON, and never read: it is the signatures context's to give a
 * meaning to, and this context does not import that one. Whoever applies
 * routing checks it first (docs/signatures.md, "Where a source's `verify`
 * is kept").
 */
import { Schema } from "effect";
import { DestinationName, SourceName, Topic, Recipient } from "./Names.ts";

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

/** A subscription address appears in routing and history. Never accept
 * embedded credentials or a Slack incoming webhook as an endpoint. */
export const SubscriberUrl = DestinationUrl.check(
  Schema.makeFilter(
    (text) => {
      const url = new URL(text);
      return (
        (url.protocol === "https:" ||
          ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        !/(^|\.)hooks\.slack(?:-gov)?\.com\.?$/i.test(url.hostname)
      );
    },
    {
      expected:
        "HTTPS or a loopback endpoint without credentials, query or fragment",
    },
  ),
);

export const Subscription = Schema.Struct({
  recipient: Recipient,
  endpoint: Recipient,
  url: SubscriberUrl,
  events: Schema.NonEmptyArray(Topic),
});
export type Subscription = typeof Subscription.Type;
export const subscriptionName = (input: Subscription) =>
  DestinationName.make(input.recipient + "." + input.endpoint);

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

/** The most retries a destination may be given. */
export const maxRetries = 20;

const retriesExpected = `a whole number from 0 to ${maxRetries}`;

/**
 * How many times a failed delivery to a destination is tried again: a
 * whole number from 0 to 20. Fewer than the schedule's nine cuts it short,
 * more adds 8-hour waits to it, and 0 never retries.
 */
export const Retries = Schema.Number.check(
  Schema.isInt({ expected: retriesExpected }),
  Schema.isBetween(
    { minimum: 0, maximum: maxRetries },
    { expected: retriesExpected },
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
  events: Schema.optionalKey(Schema.NonEmptyArray(Topic)),
  /** Absent: `defaultTimeoutSeconds`. */
  timeoutSeconds: Schema.optionalKey(TimeoutSeconds),
  /**
   * Absent: the deployment's retry schedule, as it is. Read when a failed
   * attempt's retry is decided, so a change reaches the deliveries still
   * owed to it.
   */
  retries: Schema.optionalKey(Retries),
  /**
   * Absent: the dispatcher sends it. A file only ever names the exception,
   * so routing stored before the key existed reads as it did.
   */
  via: Schema.optionalKey(Schema.Literal("listen")),
}) {}

/** The keys a source takes. */
const sourceFields = { verify: Schema.optionalKey(Schema.Json) };

/**
 * What is said of a source. Only how it is verified, for now, and that
 * kept as written: a preset's name, or an object (`{ as: "stripe", mode:
 * "report" }`). Absent: its webhooks are not verified.
 *
 * Any other key is kept too, as JSON, rather than dropped: a misspelt
 * `verfiy` dropped here would be a source that silently does not verify.
 * Whoever applies routing refuses a key a source does not take, naming it
 * (`unknownKeys`), so none is ever stored.
 */
export const Source = Schema.StructWithRest(Schema.Struct(sourceFields), [
  Schema.Record(Schema.String, Schema.Json),
]);
export type Source = typeof Source.Type;

/** Webhooks from `source` are sent to `destination`. */
export class Connection extends Schema.Class<Connection>(
  "@durablehooks/routing/Connection",
)({
  source: SourceName,
  destination: DestinationName,
}) {}

/**
 * One place a webhook is to be sent: a destination by name, its URL, how
 * long it is given to answer, who sends it, and how many retries it has
 * when it says (absent: the schedule's).
 */
export interface Target {
  readonly destination: DestinationName;
  readonly url: DestinationUrl;
  readonly timeoutSeconds: number;
  readonly via: Via;
  readonly retries?: number;
}

const RoutingFields = Schema.Struct({
  // Keyed by plain strings and checked below. A record keyed by the branded
  // name would silently drop an entry whose name is malformed, and a
  // destination that quietly disappears is worse than an error.
  destinations: Schema.Record(Schema.String, Destination),
  connections: Schema.Array(Connection),
  /**
   * Sources by name, checked below as destinations are. Absent: none is
   * said anything of, so routing stored before the key existed reads, and
   * writes back, as it did.
   */
  sources: Schema.optionalKey(Schema.Record(Schema.String, Source)),
});

/** The keys each part of routing takes, as a config file writes it. */
const known = {
  routing: Object.keys(RoutingFields.fields),
  destination: Object.keys(Destination.fields),
  connection: Object.keys(Connection.fields),
  source: Object.keys(sourceFields),
} as const;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** One key routing does not take, where it is, and what is taken there. */
export interface UnknownKey {
  /** Where it is, as a config file writes it: `sources.stripe`. Empty at the top. */
  readonly at: string;
  readonly key: string;
  /** Which part of routing it is in: a source, a destination, a connection. */
  readonly part: keyof typeof known;
  readonly known: ReadonlyArray<string>;
  /** Which key, and the keys there are, without where. */
  readonly problem: string;
  /** Said whole: where, which key, and the keys there are. */
  readonly message: string;
}

const unknownIn = (
  value: unknown,
  part: keyof typeof known,
  at: string,
): ReadonlyArray<UnknownKey> => {
  if (!isObject(value)) {
    return [];
  }
  const taken = known[part];
  const where = at === "" ? "" : `${at}: `;
  const which = part === "routing" ? "routing" : `a ${part}`;
  return Object.keys(value)
    .filter((key) => !taken.includes(key))
    .map((key) => {
      const problem = `"${key}" is not a key ${which} takes. It takes ${taken.join(", ")}.`;
      return { at, key, part, known: taken, problem, message: where + problem };
    });
};

/**
 * Every key in routing, as written, that routing does not take: at the
 * top, in a destination, a connection or a source. A Schema drops a key
 * it does not know, and a misspelt one (`verfiy`, `timeoutSecond`,
 * `source` for `sources`) would be a setting silently not applied, so a
 * config file is refused for any (`dh apply`), and routing to apply for
 * one in a source wherever it is applied (`sources` keeps them, the rest
 * never reach the server). What is inside `verify` is the signatures
 * context's to check.
 */
export const unknownKeys = (input: unknown): ReadonlyArray<UnknownKey> => {
  if (!isObject(input)) {
    return [];
  }
  const entries = (value: unknown) =>
    isObject(value) ? Object.entries(value) : [];
  return [
    ...unknownIn(input, "routing", ""),
    ...entries(input["destinations"]).flatMap(([name, destination]) =>
      unknownIn(destination, "destination", `destinations.${name}`),
    ),
    ...(Array.isArray(input["connections"])
      ? input["connections"].flatMap((connection: unknown, index) =>
          unknownIn(connection, "connection", `connections[${index}]`),
        )
      : []),
    ...entries(input["sources"]).flatMap(([name, source]) =>
      unknownIn(source, "source", `sources.${name}`),
    ),
  ];
};

const isDestinationName = Schema.is(DestinationName);
const isSourceName = Schema.is(SourceName);

/**
 * Every destination and every source has a well-formed name, every
 * connection names a destination that exists, and no connection is
 * repeated.
 */
const consistent = Schema.makeFilter((routing: typeof RoutingFields.Type) => {
  for (const name of Object.keys(routing.destinations)) {
    const subscription = routing.destinations[name]?.events;
    if (name.includes(".") !== (subscription !== undefined))
      return "Outgoing destinations use recipient.endpoint and require events";
    if (subscription !== undefined) {
      const destination = routing.destinations[name];
      if (!destination || destination.via)
        return "Outgoing destinations use HTTP dispatch";
      if (!Schema.is(SubscriberUrl)(destination.url))
        return "Use HTTPS or loopback without credentials, query or fragment";
    }
    if (!isDestinationName(name)) {
      return `destination "${name}": a name is lower-case letters, digits, - or _, at most 63 characters`;
    }
  }
  for (const name of Object.keys(routing.sources ?? {})) {
    if (!isSourceName(name)) {
      return `source "${name}": a name is lower-case letters, digits, - or _, at most 63 characters`;
    }
  }
  const seen = new Set<string>();
  for (const connection of routing.connections) {
    if (connection.destination.includes("."))
      return "Incoming sources cannot connect to outgoing destinations";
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
      ...(destination.retries === undefined
        ? {}
        : { retries: destination.retries }),
    };
  }

  /**
   * How this source is verified, exactly as it was written, or `undefined`
   * when routing says nothing of it: its webhooks are then not verified.
   * Read by the signatures context, never here.
   */
  verifyOf(source: SourceName): Schema.Json | undefined {
    const sources = this.sources;
    if (sources === undefined || !Object.hasOwn(sources, source)) {
      return undefined;
    }
    return sources[source]?.verify;
  }

  /** The names `sources` says something of. */
  get sourceNames(): ReadonlyArray<SourceName> {
    return Object.keys(this.sources ?? {}).filter(isSourceName);
  }

  subscribers(recipient: Recipient, type: string): ReadonlyArray<Target> {
    return Object.entries(this.destinations).flatMap(([name, destination]) => {
      if (
        !isDestinationName(name) ||
        !name.startsWith(recipient + ".") ||
        !destination.events?.includes(type)
      )
        return [];
      const target = this.target(name);
      return target ? [target] : [];
    });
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
