/**
 * What `dh` says of a failure it was given words for, where those words
 * are more than the error's own message.
 */
import { describe, expect, test } from "bun:test";
import { InvalidDestination } from "@durablehooks/routing/application/InvalidDestination";
import { refusedDestination } from "@durablehooks/routing/domain/DestinationAddress";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Option, Schema } from "effect";
import { destinationRefused } from "../src/Failures.ts";

describe("Failures", () => {
  test("a destination's URL refused names where, as the config file spells it", () => {
    expect(
      destinationRefused(
        new InvalidDestination({
          destination: "app",
          field: "url",
          message: "Why it was refused.",
        }),
      ),
    ).toBe(
      "Routing was refused, and the routing in force is unchanged:\ndestinations.app.url: Why it was refused.",
    );
  });

  test("an address on the developer's machine says how to reach it", () => {
    const refused = refusedDestination(
      Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: { app: { url: "http://localhost:3000/webhooks" } },
        connections: [],
      }),
    );
    expect(Option.isSome(refused)).toBe(true);
    const said = destinationRefused(Option.getOrThrow(refused));
    expect(said).toStartWith(
      "Routing was refused, and the routing in force is unchanged:\ndestinations.app.url: http://localhost:3000 ",
    );
    expect(said).toContain('via: "listen"');
  });
});
