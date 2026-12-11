/**
 * Routing for the harness's tests, written as the integration tests wrote
 * it: destinations by name, each a URL or a URL with settings, all
 * connected from one source (`stripe` unless said otherwise).
 *
 * The URLs are on `example.com`, a public address, so a deployed stage
 * would send to them too; the harness's destinations answer them.
 */
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Schema } from "effect";

/** A destination's URL, or its URL and its settings. */
export type DestinationSpec =
  | string
  | {
      readonly url: string;
      readonly via?: "listen";
      readonly retries?: number;
      readonly timeoutSeconds?: number;
    };

/** Routing written out in full, checked as the API checks it. */
export const routing = (definition: unknown): RoutingDefinition =>
  Schema.decodeUnknownSync(RoutingDefinition)(definition);

/** Each destination, all connected from `source`. */
export const routingTo = (
  destinations: Readonly<Record<string, DestinationSpec>>,
  source = "stripe",
): RoutingDefinition =>
  routing({
    destinations: Object.fromEntries(
      Object.entries(destinations).map(([name, spec]) => [
        name,
        typeof spec === "string" ? { url: spec } : spec,
      ]),
    ),
    connections: Object.keys(destinations).map((name) => ({
      source,
      destination: name,
    })),
  });

/** A URL on a host of its own, for the destination `name`. */
export const urlOf = (name: string, path = "/hooks") =>
  `https://${name}.example.com${path}`;
