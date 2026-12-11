/**
 * Which stacks a run starts for the journeys it was given: the local
 * journeys alone need only the stack with sign-in off, and anything else
 * both. Pure, so it is checked here without starting either.
 */
import { expect, test } from "bun:test";
import * as Instances from "../support/Instances.ts";

test("a run of the local journeys alone starts only the stack with sign-in off", () => {
  expect(Instances.stacksFor(["e2e/journeys/local"])).toBe("open");
  expect(Instances.stacksFor(["e2e/journeys/local/"])).toBe("open");
  expect(
    Instances.stacksFor([
      "e2e/journeys/local/receive.test.ts",
      "./e2e/journeys/local/cli.test.ts",
    ]),
  ).toBe("open");
});

test("any other run starts both, the whole run and a hosted journey included", () => {
  expect(Instances.stacksFor([])).toBe("both");
  expect(Instances.stacksFor(["e2e/journeys/hosted"])).toBe("both");
  expect(Instances.stacksFor(["e2e/journeys"])).toBe("both");
  expect(
    Instances.stacksFor([
      "e2e/journeys/local/receive.test.ts",
      "e2e/journeys/hosted/context.test.ts",
    ]),
  ).toBe("both");
  expect(Instances.stacksFor(["e2e/journeys/localish.test.ts"])).toBe("both");
});
