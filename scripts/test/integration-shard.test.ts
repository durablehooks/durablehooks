/**
 * How the integration files are packed onto CI's runners: every file once,
 * the slowest spread apart, and a file with no timing still run.
 */
import { describe, expect, test } from "bun:test";
import { pack } from "../integration-shard.ts";

describe("packing the integration files", () => {
  test("every file goes to exactly one runner", () => {
    const files = ["a", "b", "c", "d", "e"];
    const packed = pack(files, { a: 5, b: 4, c: 3, d: 2, e: 1 }, 2);
    expect([...packed.flat()].sort()).toEqual(files);
  });

  test("the slowest first, each onto the runner with the least so far", () => {
    // In name order, a cut could only put the slow file with a neighbour.
    const packed = pack(["a", "relay", "z"], { a: 30, relay: 90, z: 30 }, 2);
    expect(packed).toEqual([["relay"], ["a", "z"]]);
  });

  test("a file with no timing is weighed as the average, and run", () => {
    const packed = pack(["a", "b", "new"], { a: 100, b: 20 }, 2);
    expect(packed).toEqual([["a"], ["b", "new"]]);
  });

  test("the same files and timings always pack the same way", () => {
    const files = ["c", "a", "b", "d"];
    const timings = { a: 10, b: 10, c: 10, d: 10 };
    expect(pack(files, timings, 3)).toEqual(
      pack([...files].reverse(), timings, 3),
    );
  });
});
