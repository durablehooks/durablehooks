/** An event's name, as `dh trigger`, `dh example` and the agent tools take
 * it: every bundled event's, and none that could change a terminal, start
 * another header or reach outside the project's fixtures. */
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Fixtures from "@durablehooks/fixtures/Fixtures";
import { DateTime, Effect, Path, Schema } from "effect";
import { Session, type Active } from "../src/DevelopmentProject.ts";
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

describe("ProjectFixtures.example", () => {
  const createdAt = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({
        workflow_run: Schema.Struct({ created_at: Schema.String }),
      }),
    ),
  );

  test("a CI run's two steps built at one time tell one history across a second's boundary", async () => {
    const root = await mkdtemp(join(tmpdir(), "dh-fixtures-"));
    try {
      const active: Active = {
        folder: join(root, "session"),
        root,
        session: Schema.decodeUnknownSync(Session)({
          source: "github",
          to: "http://127.0.0.1:1/hook",
          preset: null,
        }),
      };
      const created = (event: string, at: string) =>
        Effect.runPromise(
          Project.example("github", event, {
            seed: "one run",
            at: DateTime.makeUnsafe(at),
            active,
          }).pipe(Effect.provide(Path.layer)),
        ).then((built) => createdAt(built.body).workflow_run.created_at);
      // Built a millisecond apart, either side of a second: the run is
      // made a second apart, which is why a scenario builds every step at
      // the time it started.
      const before = "2026-12-13T12:00:00.999Z";
      const after = "2026-12-13T12:00:01.001Z";
      expect(await created("workflow_run.completed", before)).not.toBe(
        await created("workflow_run.completed.rerun", after),
      );
      expect(await created("workflow_run.completed", before)).toBe(
        await created("workflow_run.completed.rerun", before),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
