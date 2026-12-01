/**
 * The routing the scenarios need, and whether what is applied is it.
 *
 * Acme applies its environment's routing itself, through the public API, as
 * a customer's CI would with `dh apply`: one source per scenario, connected
 * to that scenario's receivers, each a destination named after the
 * receiver at `<Acme's origin>/hooks/<receiver>`. Written in the API's own
 * shape (a definition of destinations and connections), with a Schema of
 * Acme's own, from the documentation ("Config file").
 *
 * A scenario whose source the service verifies (`signed`) also says so, in
 * `sources`: `{ "verify": "stripe" }`, Stripe's preset in `enforce` mode.
 * Only those scenarios' sources are named there, so every other source
 * does not verify, and its provider's signature arrives as it was sent. A
 * service from before sources verified may refuse `sources`, or keep the
 * rest and drop it; Acme then applies the routing without the verifying
 * scenarios (`unsigned`), so the others are sent as ever.
 */
import { Schema } from "effect";
import { defaultTimeoutSeconds, type Scenario } from "./Scenario.ts";

export class RoutedDestination extends Schema.Class<RoutedDestination>(
  "acme/RoutedDestination",
)({
  url: Schema.String,
  timeoutSeconds: Schema.optionalKey(Schema.Int),
  via: Schema.optionalKey(Schema.String),
}) {}

export class RoutedConnection extends Schema.Class<RoutedConnection>(
  "acme/RoutedConnection",
)({
  source: Schema.String,
  destination: Schema.String,
}) {}

/**
 * What routing says of a source beyond where it goes: how it is verified,
 * as the config file writes it. Kept as written, so it is any JSON here.
 */
export class RoutedSource extends Schema.Class<RoutedSource>(
  "acme/RoutedSource",
)({
  verify: Schema.optionalKey(Schema.Unknown),
}) {}

/** A routing definition, as `PUT /v1/environments/:id/routing` takes it. */
export class RoutingDocument extends Schema.Class<RoutingDocument>(
  "acme/RoutingDocument",
)({
  sources: Schema.optionalKey(Schema.Record(Schema.String, RoutedSource)),
  destinations: Schema.Record(Schema.String, RoutedDestination),
  connections: Schema.Array(RoutedConnection),
}) {}

/** How a `signed` scenario's source verifies: Stripe's preset, in `enforce` mode. */
export const verifyAsStripe = "stripe";

/** Where a receiver is, under Acme's origin. */
export const receiverUrl = (origin: string, receiver: string): string =>
  `${origin.replace(/\/+$/, "")}/hooks/${receiver}`;

/** The routing every scenario's events need. */
export const desired = (
  scenarios: ReadonlyArray<Scenario>,
  origin: string,
): RoutingDocument => {
  const destinations: Record<string, RoutedDestination> = {};
  const connections: Array<RoutedConnection> = [];
  const sources: Record<string, RoutedSource> = {};
  for (const scenario of scenarios) {
    if (scenario.signed !== undefined) {
      sources[scenario.source] = new RoutedSource({ verify: verifyAsStripe });
    }
    for (const receiver of scenario.receivers) {
      destinations[receiver.name] = new RoutedDestination({
        url: receiverUrl(origin, receiver.name),
        ...(receiver.timeoutSeconds === undefined
          ? {}
          : { timeoutSeconds: receiver.timeoutSeconds }),
      });
      connections.push(
        new RoutedConnection({
          source: scenario.source,
          destination: receiver.name,
        }),
      );
    }
  }
  return new RoutingDocument({
    ...(Object.keys(sources).length === 0 ? {} : { sources }),
    destinations,
    connections,
  });
};

/** The scenarios whose sources do not verify: what a service before verifying can route. */
export const unsigned = (
  scenarios: ReadonlyArray<Scenario>,
): ReadonlyArray<Scenario> =>
  scenarios.filter((scenario) => scenario.signed === undefined);

/** `sources` as comparable lines: each source and how it verifies. */
const sourceKeys = (document: RoutingDocument): ReadonlyArray<string> =>
  Object.entries(document.sources ?? {})
    .filter(([, source]) => source.verify !== undefined)
    .map(([name, source]) => `${name} ${JSON.stringify(source.verify)}`)
    .sort();

/**
 * Whether a routing the service holds says every source `wanted` verifies
 * as `wanted` says: a service that dropped `sources` does not.
 */
export const keepsSources = (
  held: RoutingDocument,
  wanted: RoutingDocument,
): boolean => {
  const kept = new Set(sourceKeys(held));
  return sourceKeys(wanted).every((key) => kept.has(key));
};

const destinationKey = (name: string, destination: RoutedDestination) =>
  `${name} ${destination.url} ${destination.timeoutSeconds ?? defaultTimeoutSeconds} ${destination.via ?? "dispatch"}`;

/**
 * Whether two routings send the same sources to the same places, and
 * verify the same sources the same way.
 */
export const same = (a: RoutingDocument, b: RoutingDocument): boolean => {
  const keys = (document: RoutingDocument) => ({
    sources: sourceKeys(document),
    destinations: Object.entries(document.destinations)
      .map(([name, destination]) => destinationKey(name, destination))
      .sort(),
    connections: document.connections
      .map((connection) => `${connection.source} ${connection.destination}`)
      .sort(),
  });
  return JSON.stringify(keys(a)) === JSON.stringify(keys(b));
};
