/**
 * The control plane's origin, as sign-in trusts it: what the stack bound,
 * and nothing else.
 */
import { describe, expect } from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { it } from "@durablehooks/testing/it";
import { Effect, Option } from "effect";
import * as AdminOrigin from "../src/AdminOrigin.ts";

const originIn = (env: Record<string, unknown>) =>
  AdminOrigin.adminOrigin.pipe(
    Effect.provideService(Cloudflare.Workers.WorkerEnvironment, env),
  );

describe("AdminOrigin", () => {
  it.effect("is what the stack bound, without a slash", () =>
    Effect.gen(function* () {
      expect(
        yield* originIn({
          [AdminOrigin.bindingName]: "https://admin.example.workers.dev/",
        }),
      ).toEqual(Option.some("https://admin.example.workers.dev"));
      expect(
        yield* originIn({ [AdminOrigin.bindingName]: "http://localhost:4403" }),
      ).toEqual(Option.some("http://localhost:4403"));
    }),
  );

  it.effect(
    "is unknown while the stack is planned, whatever the shell says",
    () =>
      Effect.gen(function* () {
        expect(yield* originIn({})).toEqual(Option.none());
        expect(
          yield* originIn({
            DURABLEHOOKS_ADMIN_URL: "https://elsewhere.example",
            DURABLEHOOKS_DOMAIN: "hooks.example.com",
          }),
        ).toEqual(Option.none());
      }),
  );
});
