/**
 * What a person is told of an environment's secrets: one line per kind and
 * name that has a current secret, sources first, and its previous ones
 * newest first. Built from records, which hold no secret.
 */
import { describe, expect, test } from "bun:test";
import { DateTime } from "effect";
import { SecretRecord } from "../src/domain/SecretRecord.ts";
import { summarize } from "../src/domain/SecretSummary.ts";

const at = (millis: number) => DateTime.makeUnsafe(millis);

const record = (
  fields: Partial<ConstructorParameters<typeof SecretRecord>[0]> &
    Pick<SecretRecord, "kind" | "name" | "version">,
) =>
  new SecretRecord({
    lastFour: `v${fields.version}`,
    setAt: at(fields.version * 1000),
    setBy: "usr_owner",
    acceptedUntil: null,
    ...fields,
  });

describe("summarize", () => {
  test("one per name with a current secret, sources first, then by name", () => {
    const summaries = summarize([
      record({ kind: "destination", name: "app", version: 1 }),
      record({ kind: "source", name: "stripe", version: 1 }),
      record({ kind: "source", name: "github", version: 1 }),
    ]);

    expect(summaries.map((summary) => [summary.kind, summary.name])).toEqual([
      ["source", "github"],
      ["source", "stripe"],
      ["destination", "app"],
    ]);
  });

  test("the previous ones beside the current one, newest first", () => {
    const [summary] = summarize([
      record({
        kind: "source",
        name: "stripe",
        version: 1,
        acceptedUntil: at(9000),
      }),
      record({ kind: "source", name: "stripe", version: 3 }),
      record({
        kind: "source",
        name: "stripe",
        version: 2,
        acceptedUntil: at(8000),
      }),
    ]);

    expect(summary?.lastFour).toBe("v3");
    expect(
      summary?.previous.map((previous) => [
        previous.lastFour,
        DateTime.toEpochMillis(previous.acceptedUntil),
      ]),
    ).toEqual([
      ["v2", 8000],
      ["v1", 9000],
    ]);
  });

  test("a name with only previous ones is not listed", () => {
    expect(
      summarize([
        record({
          kind: "source",
          name: "stripe",
          version: 1,
          acceptedUntil: at(9000),
        }),
      ]),
    ).toEqual([]);
  });
});
