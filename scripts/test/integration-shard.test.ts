/**
 * How the integration lanes are packed onto CI's runners: every lane once,
 * the slowest spread apart, and a lane with no timing still run.
 */
import { describe, expect, test } from "bun:test";
import * as Lanes from "../../test/integration/Lanes.ts";
import { pack } from "../integration-shard.ts";

describe("packing the integration lanes", () => {
  test("every lane goes to exactly one runner", () => {
    const lanes = ["a", "b", "c", "d", "e"];
    const packed = pack(lanes, { a: 5, b: 4, c: 3, d: 2, e: 1 }, 2);
    expect([...packed.flat()].sort()).toEqual(lanes);
  });

  test("the slowest first, each onto the runner with the least so far", () => {
    // In name order, a cut could only put the slow lane with a neighbour.
    const packed = pack(["a", "open", "z"], { a: 30, open: 90, z: 30 }, 2);
    expect(packed).toEqual([["open"], ["a", "z"]]);
  });

  test("a lane with no timing is weighed as the average, and run", () => {
    const packed = pack(["a", "b", "new"], { a: 100, b: 20 }, 2);
    expect(packed).toEqual([["a"], ["b", "new"]]);
  });

  test("the same lanes and timings always pack the same way", () => {
    const lanes = ["c", "a", "b", "d"];
    const timings = { a: 10, b: 10, c: 10, d: 10 };
    expect(pack(lanes, timings, 3)).toEqual(
      pack([...lanes].reverse(), timings, 3),
    );
  });

  test("the timings name every lane there is, and no other", async () => {
    const { lanes } = (await Bun.file(
      new URL("../../test/integration/timings.json", import.meta.url),
    ).json()) as { lanes: Record<string, number> };
    expect(Object.keys(lanes).sort()).toEqual([...Lanes.names].sort());
  });
});

describe("the lanes", () => {
  test("every file is in one lane", () => {
    const files = Lanes.names.flatMap(
      (name) => Lanes.lanes[name].files as ReadonlyArray<string>,
    );
    expect(new Set(files).size).toBe(files.length);
  });

  test("a lane's settings are the defaults and its own, and its stage is its own", () => {
    expect(Lanes.settingsOf("destinations")).toMatchObject({
      DURABLEHOOKS_AUTH: "false",
      DURABLEHOOKS_DESTINATIONS: "public",
      DURABLEHOOKS_QUEUE_BATCH_WAIT: "0 millis",
    });
    expect(Lanes.settingsOf("open")["DURABLEHOOKS_DESTINATIONS"]).toBe("any");
    expect(Lanes.stageOf("test_me", "secrets-key")).toBe("test_me_secrets_key");
  });

  test("a file's people are its own", () => {
    expect(Lanes.person("passkeys", "owner")).not.toBe(
      Lanes.person("alerts", "owner"),
    );
    expect(Lanes.laneOf("test/integration/relay.test.ts")).toBe("open");
    expect(Lanes.laneOf("nowhere.test.ts")).toBeUndefined();
  });
});
