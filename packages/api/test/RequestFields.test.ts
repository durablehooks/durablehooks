/**
 * The `fields` of a list of requests, as the API reads its one query
 * parameter: the paths taken, and the refusals that say why.
 */
import { describe, expect, test } from "bun:test";
import { Result } from "effect";
import * as RequestFields from "../src/RequestFields.ts";

describe("RequestFields.read", () => {
  test("none is no columns", () => {
    expect(RequestFields.read(undefined)).toEqual(Result.succeed(undefined));
    expect(RequestFields.read(" , ")).toEqual(Result.succeed(undefined));
  });

  test("takes up to three paths, each once, in order", () => {
    expect(
      RequestFields.read("data.object.amount, type,items[0].id,type"),
    ).toEqual(Result.succeed(["data.object.amount", "type", "items[0].id"]));
  });

  test("refuses a path it cannot read, naming it", () => {
    const read = RequestFields.read("type,$.data");
    expect(Result.isFailure(read)).toBe(true);
    const error = Result.isFailure(read) ? read.failure : undefined;
    expect(error?._tag).toBe("InvalidField");
    expect(error?.field).toBe("$.data");
    expect(error?.message).toContain("data.object.amount");
  });

  test("refuses a fourth", () => {
    const read = RequestFields.read("a,b,c,d");
    expect(Result.isFailure(read) && read.failure.message).toBe(
      "A list reads at most 3 fields; 4 were asked for",
    );
  });
});
