/**
 * The routing the scenarios need, and whether what is applied is it.
 *
 * Acme applies its environment's routing itself, through the public API, as
 * a customer's CI would with `dh apply`: one source per scenario, connected
 * to that scenario's receivers, each a destination named after the
 * receiver at `<Acme's origin>/hooks/<receiver>`. Written in the API's own
 * shape (a definition of destinations and connections), with a Schema of
 * Acme's own, from the documentation ("Config file").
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

/** A routing definition, as `PUT /v1/environments/:id/routing` takes it. */
export class RoutingDocument extends Schema.Class<RoutingDocument>(
  "acme/RoutingDocument",
)({
  destinations: Schema.Record(Schema.String, RoutedDestination),
  connections: Schema.Array(RoutedConnection),
}) {}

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
  for (const scenario of scenarios) {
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
  return new RoutingDocument({ destinations, connections });
};

const destinationKey = (name: string, destination: RoutedDestination) =>
  `${name} ${destination.url} ${destination.timeoutSeconds ?? defaultTimeoutSeconds} ${destination.via ?? "dispatch"}`;

/** Whether two routings send the same sources to the same places. */
export const same = (a: RoutingDocument, b: RoutingDocument): boolean => {
  const keys = (document: RoutingDocument) => ({
    destinations: Object.entries(document.destinations)
      .map(([name, destination]) => destinationKey(name, destination))
      .sort(),
    connections: document.connections
      .map((connection) => `${connection.source} ${connection.destination}`)
      .sort(),
  });
  return JSON.stringify(keys(a)) === JSON.stringify(keys(b));
};
