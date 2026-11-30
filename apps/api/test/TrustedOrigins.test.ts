/**
 * The origins a session cookie may act from: what the stack bound for the
 * web and admin Workers, and an `Origin` header compared with them.
 */
import { describe, expect, test } from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { it } from "@durablehooks/testing/it";
import { Effect } from "effect";
import * as AdminOrigin from "../src/AdminOrigin.ts";
import * as TrustedOrigins from "../src/TrustedOrigins.ts";
import * as WebOrigin from "../src/WebOrigin.ts";

const trustedIn = (env: Record<string, unknown>) =>
  TrustedOrigins.trustedOrigins.pipe(
    Effect.provideService(Cloudflare.Workers.WorkerEnvironment, env),
  );

describe("TrustedOrigins", () => {
  it.effect("are the web and admin origins the stack bound", () =>
    Effect.gen(function* () {
      expect(
        yield* trustedIn({
          [WebOrigin.bindingName]: "https://hooks.example.com/",
          [AdminOrigin.bindingName]: "https://admin.hooks.example.com",
        }),
      ).toEqual([
        "https://hooks.example.com",
        "https://admin.hooks.example.com",
      ]);
      expect(yield* trustedIn({})).toEqual([]);
    }),
  );

  const trusted = ["https://hooks.example.com", "http://localhost:4402"];
  const cases: ReadonlyArray<readonly [string | undefined, boolean]> = [
    ["https://hooks.example.com", true],
    ["http://localhost:4402", true],
    ["https://hooks.example.com/", true],
    ["https://elsewhere.example", false],
    ["http://hooks.example.com", false],
    ["https://hooks.example.com.evil.example", false],
    ["http://localhost:4401", false],
    ["null", false],
    ["", false],
    [undefined, false],
  ];
  for (const [origin, expected] of cases) {
    test(`${String(origin)} is ${expected ? "trusted" : "not trusted"}`, () => {
      expect(TrustedOrigins.isTrusted(trusted, origin)).toBe(expected);
    });
  }
});
