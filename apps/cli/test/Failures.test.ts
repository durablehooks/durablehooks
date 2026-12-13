/**
 * What `dh` says of a failure it was given words for, where those words
 * are more than the error's own message.
 */
import { describe, expect, test } from "bun:test";
import { InvalidDestination } from "@durablehooks/routing/application/InvalidDestination";
import { refusedDestination } from "@durablehooks/routing/domain/DestinationAddress";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Option, Schema } from "effect";
import { PlanLimitReached } from "@durablehooks/api/Billing";
import {
  destinationRefused,
  planLimitReached,
  settledAlready,
  stillSending,
} from "../src/Failures.ts";

describe("Failures", () => {
  test("a cancel refused says why and what to do", () => {
    expect(stillSending("dlv_1")).toBe(
      "dlv_1 is being sent. Try again in a moment.",
    );
    expect(settledAlready("dlv_1", "delivered")).toBe(
      "dlv_1 is delivered already. To send it again: dh deliveries replay dlv_1",
    );
  });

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
      "Routing refused (unchanged):\ndestinations.app.url: Why it was refused.",
    );
  });

  test("a localhost connection names the CLI flag and keeps apply's advice separate", () => {
    const message = destinationRefused(
      new InvalidDestination({
        destination: "app",
        field: "url",
        kind: "this-machine",
        message: 'give the destination via: "listen"',
      }),
    );
    expect(message).toContain("--listen");
    expect(message).toContain("dh listen");
    expect(message).not.toContain("via:");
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
      "Routing refused (unchanged):\ndestinations.app.url: http://localhost:3000 ",
    );
    expect(said).toContain('via: "listen"');
  });

  test("a plan's limit is said in the API's words, after what was left unchanged for routing", () => {
    const retries = new PlanLimitReached({
      limit: "retries",
      plan: "free",
      allowed: 9,
      message:
        "Free allows 9 retries a destination, and app has 10. Give it 9 or fewer, or upgrade the plan.",
    });
    const environments = new PlanLimitReached({
      limit: "environments",
      plan: "free",
      allowed: 2,
      message: "Free includes 2 environments. Upgrade the plan to add another.",
    });

    expect(planLimitReached(retries)).toBe(
      `Routing refused (unchanged):\n${retries.message}`,
    );
    expect(planLimitReached(environments)).toBe(environments.message);
  });
});
