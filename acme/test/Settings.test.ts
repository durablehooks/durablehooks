/**
 * What Acme refuses to start with: a key it would send in the clear, and a
 * budget of fetches a tick could never send with.
 */
import { describe, expect, test } from "bun:test";
import { Result, Schema } from "effect";
import {
  FetchBudgetFromString,
  minimumFetchBudget,
} from "../src/application/Budget.ts";
import { refusal } from "../src/application/Settings.ts";

describe("the API's address", () => {
  test("with a key, https, or plain http to this machine only", () => {
    expect(refusal("https://api.durablehooks.workers.dev", true)).toBeNull();
    expect(refusal("http://localhost:4701", true)).toBeNull();
    expect(refusal("http://127.0.0.1:4701", true)).toBeNull();
    expect(refusal("http://api.durablehooks.workers.dev", true)).toContain(
      "must be https when ACME_API_KEY is set",
    );
  });

  test("with no key, any http or https address", () => {
    expect(refusal("http://api.example.test", false)).toBeNull();
    expect(refusal("ftp://api.example.test", false)).toContain(
      "must be http or https",
    );
    expect(refusal("not a url", false)).toContain("is not an address");
  });
});

describe("the budget of fetches", () => {
  const decode = Schema.decodeUnknownResult(FetchBudgetFromString);

  test("at least enough to confirm the routing, learn where to send, and send", () => {
    expect(Result.isSuccess(decode(String(minimumFetchBudget)))).toBe(true);
    expect(Result.isSuccess(decode("40"))).toBe(true);
    for (const refused of ["0", "1", String(minimumFetchBudget - 1), "2.5"]) {
      expect(Result.isFailure(decode(refused))).toBe(true);
    }
  });
});
