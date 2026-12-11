/**
 * Where a workspace stands against its allowance: near from 80%, reached
 * from 100%, refused from 110% on Free only; a paid plan is reached however
 * far past it goes.
 */
import { describe, expect, test } from "bun:test";
import { stateOf } from "../src/domain/Allowance.ts";
import * as Plan from "../src/domain/Plan.ts";

describe("Allowance", () => {
  test("on Free: ok, near from 80%, reached from 100%, refused from 110%", () => {
    expect(stateOf(Plan.free, 0)).toBe("ok");
    expect(stateOf(Plan.free, 7_999)).toBe("ok");
    expect(stateOf(Plan.free, 8_000)).toBe("near");
    expect(stateOf(Plan.free, 9_999)).toBe("near");
    expect(stateOf(Plan.free, 10_000)).toBe("reached");
    expect(stateOf(Plan.free, 10_999)).toBe("reached");
    expect(stateOf(Plan.free, 11_000)).toBe("refused");
    expect(stateOf(Plan.free, 1_000_000)).toBe("refused");
  });

  test("a paid plan is never refused", () => {
    expect(stateOf(Plan.pro, 199_999)).toBe("ok");
    expect(stateOf(Plan.pro, 200_000)).toBe("near");
    expect(stateOf(Plan.pro, 250_000)).toBe("reached");
    expect(stateOf(Plan.pro, 10_000_000)).toBe("reached");
    expect(stateOf(Plan.scale, 3_300_000)).toBe("reached");
  });

  test("with a small allowance, the shares are not rounded across a boundary", () => {
    const free = Plan.Catalog.make({ freeAllowance: 5 }).free;

    expect(stateOf(free, 3)).toBe("ok");
    expect(stateOf(free, 4)).toBe("near");
    expect(stateOf(free, 5)).toBe("reached");
    // 110% of 5 is 5.5: refused from the sixth.
    expect(stateOf(free, 6)).toBe("refused");
  });
});
