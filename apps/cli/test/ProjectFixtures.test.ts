/** An event's name, as `dh trigger`, `dh example` and the agent tools take
 * it: every bundled event's, and none that could change a terminal, start
 * another header or reach outside the project's fixtures. */
import { describe, expect, test } from "bun:test";
import * as Fixtures from "@durablehooks/fixtures/Fixtures";
import { Schema } from "effect";
import * as Project from "../src/ProjectFixtures.ts";

const valid = Schema.is(Project.Event);

describe("ProjectFixtures.Event", () => {
  test("takes every bundled event and a provider's topics", () => {
    for (const fixture of Fixtures.fixtures)
      expect(valid(fixture.event), fixture.event).toBe(true);
    for (const name of [
      "workflow_job",
      "workflow_job.completed",
      "orders/updated",
      "v2.core.event_destination.ping",
      "ci_failure",
      "a".repeat(150),
    ])
      expect(valid(name), name).toBe(true);
  });

  test("refuses control characters, spaces and names that start outside a letter or digit", () => {
    for (const name of [
      "",
      "workflow_job\u001b[31m",
      "workflow_job\nx-evil: 1",
      "workflow_job\r",
      "a\u0000b",
      "push event",
      "../push",
      "-push",
      "push;rm",
      "a".repeat(151),
    ])
      expect(valid(name), JSON.stringify(name)).toBe(false);
  });
});
