import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { ConfigProvider, Effect } from "effect";
import * as WebOrigin from "../src/WebOrigin.ts";

const originWith = (settings: Record<string, string>) =>
  Effect.gen(function* () {
    return yield* WebOrigin.webOrigin;
  }).pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown(settings),
    ),
  );

describe("WebOrigin", () => {
  it.effect("is the local web port when nothing says otherwise", () =>
    Effect.gen(function* () {
      expect(yield* originWith({})).toBe("http://localhost:4402");
      expect(yield* originWith({ DURABLEHOOKS_DEV_WEB_PORT: "4602" })).toBe(
        "http://localhost:4602",
      );
    }),
  );

  it.effect("is the stack's domain when it has one", () =>
    Effect.gen(function* () {
      expect(
        yield* originWith({ DURABLEHOOKS_DOMAIN: "hooks.example.com" }),
      ).toBe("https://hooks.example.com");
    }),
  );

  it.effect("is the stated address before anything else, without a slash", () =>
    Effect.gen(function* () {
      expect(
        yield* originWith({
          DURABLEHOOKS_WEB_URL: "https://web.example.workers.dev/",
          DURABLEHOOKS_DOMAIN: "hooks.example.com",
        }),
      ).toBe("https://web.example.workers.dev");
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
