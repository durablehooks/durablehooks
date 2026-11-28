import { describe, expect } from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { it } from "@durablehooks/testing/it";
import { Effect, Option } from "effect";
import * as WebOrigin from "../src/WebOrigin.ts";

const originIn = (env: Record<string, unknown>) =>
  WebOrigin.webOrigin.pipe(
    Effect.provideService(Cloudflare.Workers.WorkerEnvironment, env),
  );

describe("WebOrigin", () => {
  it.effect("is what the stack bound, without a slash", () =>
    Effect.gen(function* () {
      expect(
        yield* originIn({
          [WebOrigin.bindingName]: "https://web.example.workers.dev/",
        }),
      ).toEqual(Option.some("https://web.example.workers.dev"));
      expect(
        yield* originIn({ [WebOrigin.bindingName]: "http://localhost:4502" }),
      ).toEqual(Option.some("http://localhost:4502"));
    }),
  );

  it.effect(
    "is unknown while the stack is planned, whatever the shell says",
    () =>
      Effect.gen(function* () {
        expect(yield* originIn({})).toEqual(Option.none());
        // A variable of the old name, or the domain, is not an origin.
        expect(
          yield* originIn({
            DURABLEHOOKS_WEB_URL: "https://elsewhere.example",
            DURABLEHOOKS_DOMAIN: "hooks.example.com",
          }),
        ).toEqual(Option.none());
      }),
  );

  it.effect("sends a device code on to the dashboard, code and all", () =>
    Effect.sync(() => {
      expect(
        WebOrigin.devicePage(
          "https://hooks.example.com",
          "?user_code=ABCD-EFGH",
        ),
      ).toBe("https://hooks.example.com/app/device?user_code=ABCD-EFGH");
      expect(WebOrigin.devicePage("http://localhost:4402", "")).toBe(
        "http://localhost:4402/app/device",
      );
    }),
  );
});
