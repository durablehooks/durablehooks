/**
 * What was added to an environment's routing one at a time, outside a
 * config file, since a definition was last applied whole: each destination
 * added, and each connection, by connecting (`Connect.ts`).
 *
 * It is how a config file is known to be behind. A file applied whole
 * replaces routing, so a file that leaves out what the dashboard added
 * would silently take it away: applying one is refused while it leaves any
 * of this out, unless forced (`RoutingAhead`), and once a file is applied
 * there is nothing added outside it.
 */
import { Effect, Option, Schema } from "effect";
import { SourceName, DestinationName } from "./Names.ts";
import { Connection, type RoutingDefinition } from "./RoutingDefinition.ts";

export const Verification = Schema.Struct({
  name: SourceName,
  verify: Schema.String,
});

export class Added extends Schema.Class<Added>("@durablehooks/routing/Added")({
  /** Destinations added one at a time, by name, in the order added. */
  sources: Schema.optionalKey(Schema.Array(Verification)),
  destinations: Schema.Array(DestinationName),
  /** Connections added one at a time, in the order added. */
  connections: Schema.Array(Connection),
}) {
  /** Nothing added: what routing has after a definition is applied whole. */
  static readonly none = new Added({ destinations: [], connections: [] });
}

/**
 * `added` on routing in force: nothing where it is absent, as on routing
 * stored or served before it existed.
 */
export const AddedField = Added.pipe(
  Schema.withDecodingDefaultKey(
    Effect.succeed({ destinations: [], connections: [] }),
  ),
  Schema.withConstructorDefault(Effect.succeed(Added.none)),
);

const sameConnection = (a: Connection, b: Connection) =>
  a.source === b.source && a.destination === b.destination;

/** `added` with these appended, each only if it is not there already. */
export const including = (
  added: Added,
  more: {
    readonly verification?: typeof Verification.Type;
    readonly destination?: DestinationName | undefined;
    readonly connection?: Connection | undefined;
  },
): Added => {
  const { destination, connection } = more;
  return new Added({
    ...(more.verification
      ? { sources: [...(added.sources ?? []), more.verification] }
      : added.sources
        ? { sources: added.sources }
        : {}),
    destinations:
      destination === undefined || added.destinations.includes(destination)
        ? added.destinations
        : [...added.destinations, destination],
    connections:
      connection === undefined ||
      added.connections.some((known) => sameConnection(known, connection))
        ? added.connections
        : [...added.connections, connection],
  });
};

/** What of `added` a definition about to be applied leaves out. */
export interface LeftOut {
  readonly sources: readonly (typeof Verification.Type)[];
  /**
   * Destinations added that it does not name, and any a connection left
   * out needs that it does not name either: a connection cannot be kept
   * without its destination.
   */
  readonly destinations: ReadonlyArray<DestinationName>;
  /** Connections added that it does not have. */
  readonly connections: ReadonlyArray<Connection>;
}

// A bare preset is shorthand for its enforcing form. Refuse any extra
// settings here so applying a file cannot silently change verification.
const unmodified = Schema.decodeUnknownOption(
  Schema.Struct({
    as: Schema.String,
    mode: Schema.optionalKey(Schema.Literal("enforce")),
  }),
  { onExcessProperty: "error" },
);

export const matchesPreset = (
  verify: Schema.Json | undefined,
  preset: string,
) =>
  verify === preset ||
  Option.exists(unmodified(verify), (form) => form.as === preset);

/** What of `added` this definition leaves out: nothing when it has it all. */
export const leftOut = (
  added: Added,
  definition: RoutingDefinition,
): LeftOut => {
  const has = (name: DestinationName) =>
    Object.hasOwn(definition.destinations, name);
  const connections = added.connections.filter(
    (connection) =>
      !definition.connections.some((kept) => sameConnection(kept, connection)),
  );
  const destinations: Array<DestinationName> = [];
  for (const name of [
    ...added.destinations,
    ...connections.map((connection) => connection.destination),
  ]) {
    if (!has(name) && !destinations.includes(name)) {
      destinations.push(name);
    }
  }
  const sources = (added.sources ?? []).filter(
    ({ name, verify }) =>
      !matchesPreset(definition.sources?.[name]?.verify, verify),
  );
  return { destinations, connections, sources };
};

/** Whether anything is left out. */
export const isNothing = (out: LeftOut): boolean =>
  out.sources.length === 0 &&
  out.destinations.length === 0 &&
  out.connections.length === 0;

/** A dashboard route adds multiple targets atomically. Keep the guard
 * against an older config dropping those or earlier dashboard changes. */
export const protect = (
  added: Added,
  before: RoutingDefinition,
  after: RoutingDefinition,
) => {
  let result = added;
  for (const name of Object.keys(after.destinations)) {
    if (!Object.hasOwn(before.destinations, name))
      result = including(result, { destination: DestinationName.make(name) });
  }
  for (const connection of after.connections) {
    if (!before.connections.some((c) => sameConnection(c, connection)))
      result = including(result, { connection });
  }
  return result;
};
