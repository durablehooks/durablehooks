import { describe, expect } from "bun:test";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { it } from "@durablehooks/testing/it";
import { Effect } from "effect";
import { defineConfig, type VerifyConfig } from "../src/config.ts";
import * as ConfigFile from "../src/ConfigFile.ts";

const fixture = (name: string) =>
  new URL(`./fixtures/${name}`, import.meta.url).pathname;

describe("ConfigFile", () => {
  it.live("loads a config into the routing it describes", () =>
    Effect.gen(function* () {
      const definition = yield* ConfigFile.load(fixture("valid.config.ts"));

      expect(definition.targetsFor(SourceName.make("stripe"))).toEqual([
        {
          destination: "app",
          url: "http://localhost:3000/hooks",
          timeoutSeconds: 30,
          via: "dispatch",
        },
        {
          destination: "slow",
          url: "http://localhost:3000/slow",
          timeoutSeconds: 5,
          via: "dispatch",
          retries: 0,
        },
        {
          destination: "mine",
          url: "http://localhost:3000/mine",
          timeoutSeconds: 30,
          via: "listen",
        },
      ] as never);
    }),
  );

  it.live(
    "refuses a timeout out of range, naming the destination and the range",
    () =>
      Effect.gen(function* () {
        const error = yield* ConfigFile.load(
          fixture("timeout-out-of-range.config.ts"),
        ).pipe(Effect.flip);

        expect(error.message).toContain(
          "a whole number of seconds from 1 to 30",
        );
        expect(error.message).toContain(
          '["destinations"]["slow"]["timeoutSeconds"]',
        );
      }),
  );

  it.live(
    "refuses retries out of range, naming the destination and the range",
    () =>
      Effect.gen(function* () {
        const error = yield* ConfigFile.load(
          fixture("retries-out-of-range.config.ts"),
        ).pipe(Effect.flip);

        expect(error.message).toContain("a whole number from 0 to 20");
        expect(error.message).toContain('["destinations"]["app"]["retries"]');
      }),
  );

  it.live(
    "refuses retries misspelt, naming the key and the keys there are",
    () =>
      Effect.gen(function* () {
        const error = yield* ConfigFile.load(
          fixture("misspelt-retries.config.ts"),
        ).pipe(Effect.flip);

        expect(error.message).toContain(
          'destinations.app: "retrys" is not a key a destination takes. It takes url, events, timeoutSeconds, retries, via.',
        );
      }),
  );

  it.live("refuses a via that is not listen, naming the destination", () =>
    Effect.gen(function* () {
      const error = yield* ConfigFile.load(
        fixture("invalid-via.config.ts"),
      ).pipe(Effect.flip);

      expect(error.message).toContain('["destinations"]["app"]["via"]');
      expect(error.message).toContain('"listen"');
    }),
  );

  it.live("refuses a connection to a destination that is not defined", () =>
    Effect.gen(function* () {
      const error = yield* ConfigFile.load(
        fixture("unknown-destination.config.ts"),
      ).pipe(Effect.flip);

      expect(error.message).toContain('there is no destination "ap"');
    }),
  );

  it.live("refuses a destination whose url is not one, saying where", () =>
    Effect.gen(function* () {
      const error = yield* ConfigFile.load(
        fixture("invalid-url.config.ts"),
      ).pipe(Effect.flip);

      expect(error.message).toContain(
        'Expected an http or https URL\n  at ["destinations"]["app"]["url"]',
      );
      expect(error.message).not.toContain("    at ");
    }),
  );

  it.live(
    "loads how each source is verified, kept as written, connected or not",
    () =>
      Effect.gen(function* () {
        const definition = yield* ConfigFile.load(fixture("sources.config.ts"));

        expect(definition.verifyOf(SourceName.make("stripe"))).toBe("stripe");
        expect(definition.verifyOf(SourceName.make("github"))).toEqual({
          as: "github",
          mode: "report",
        });
        expect(definition.verifyOf(SourceName.make("internal"))).toMatchObject({
          as: "hmac",
          algorithm: "sha256",
        });
        expect(definition.verifyOf(SourceName.make("quiet"))).toBeUndefined();
        expect(definition.verifyOf(SourceName.make("shopify"))).toBeUndefined();
        expect(definition.targetsFor(SourceName.make("shopify"))).toHaveLength(
          1,
        );
        expect(definition.targetsFor(SourceName.make("github"))).toEqual([]);
      }),
  );

  it.live(
    "refuses a verify no preset or pattern has, naming the source, as the environment would",
    () =>
      Effect.gen(function* () {
        const error = yield* ConfigFile.load(
          fixture("unknown-preset.config.ts"),
        ).pipe(Effect.flip);

        expect(error.message).toContain('["sources"]["stripe"]["verify"]');
        // The presets it could have been, from the registry.
        expect(error.message).toContain('"stripe" | "github"');
      }),
  );

  it.live("refuses a source whose name is not a slug, naming it", () =>
    Effect.gen(function* () {
      const error = yield* ConfigFile.load(
        fixture("invalid-source-name.config.ts"),
      ).pipe(Effect.flip);

      expect(error.message).toContain('source "Stripe"');
    }),
  );

  it.live(
    "refuses every key routing does not take, anywhere in the file, each named with where it is and the keys there are",
    () =>
      Effect.gen(function* () {
        const error = yield* ConfigFile.load(
          fixture("misspelt-keys.config.ts"),
        ).pipe(Effect.flip);

        expect(error.message).toBe(
          [
            "It sets keys routing does not take:",
            '  "source" is not a key routing takes. It takes destinations, connections, sources.',
            '  destinations.app: "timeoutSecond" is not a key a destination takes. It takes url, events, timeoutSeconds, retries, via.',
            '  connections[0]: "destinaton" is not a key a connection takes. It takes source, destination.',
            '  sources.github: "verfiy" is not a key a source takes. It takes verify.',
          ].join("\n"),
        );
      }),
  );

  it.live("refuses a key inside verify that no form of it takes", () =>
    Effect.gen(function* () {
      const error = yield* ConfigFile.load(
        fixture("misspelt-verify.config.ts"),
      ).pipe(Effect.flip);

      expect(error.message).toContain('["tolerancSeconds"]');
      expect(error.message).toContain('["sources"]["stripe"]["verify"]');
    }),
  );

  it.live("says when the file has no default export", () =>
    Effect.gen(function* () {
      const error = yield* ConfigFile.load(
        fixture("no-default.config.ts"),
      ).pipe(Effect.flip);

      expect(error.message).toContain("no default export");
    }),
  );

  it.live("says when the file fails as it is loaded, and why", () =>
    Effect.gen(function* () {
      const error = yield* ConfigFile.load(fixture("throws.config.ts")).pipe(
        Effect.flip,
      );

      expect(error._tag).toBe("ConfigFileError");
      expect(error.path).toEndWith("fixtures/throws.config.ts");
      expect(error.message).toBe(
        "It could not be loaded: Error: the config could not be built",
      );
    }),
  );

  it.live("says when there is no such file", () =>
    Effect.gen(function* () {
      const error = yield* ConfigFile.load(fixture("missing.config.ts")).pipe(
        Effect.flip,
      );

      expect(error.message).toBe("There is no such file.");
    }),
  );
});

describe("defineConfig", () => {
  it.live(
    "rejects, in the types, a connection to an undefined destination",
    () =>
      Effect.sync(() => {
        defineConfig({
          destinations: { app: { url: "http://localhost:3000" } },
          connections: [
            { source: "stripe", destination: "app" },
            // @ts-expect-error "ap" is not one of the destinations above.
            { source: "stripe", destination: "ap" },
          ],
        });
        expect(true).toBe(true);
      }),
  );

  it.live(
    "takes a source's verify from the registry: a preset's name, a preset with its mode, or a pattern written out",
    () =>
      Effect.sync(() => {
        const verify: ReadonlyArray<VerifyConfig> = [
          "stripe",
          "standard-webhooks",
          { as: "github", mode: "report" },
          { as: "stripe", toleranceSeconds: 600 },
          { as: "token", header: "x-gitlab-token" },
          { as: "basic", mode: "report" },
        ];
        defineConfig({
          sources: {
            stripe: { verify: "stripe" },
            github: { verify: { as: "github", mode: "report" } },
            none: {},
          },
          destinations: {},
          connections: [],
        });
        expect(verify).toHaveLength(6);
      }),
  );

  it.live(
    "rejects, in the types, a preset no one has and a mode there is not",
    () =>
      Effect.sync(() => {
        defineConfig({
          sources: {
            // @ts-expect-error "strip" is not a preset's name.
            stripe: { verify: "strip" },
            // @ts-expect-error "log" is not a mode.
            github: { verify: { as: "github", mode: "log" } },
          },
          destinations: {},
          connections: [],
        });
        expect(true).toBe(true);
      }),
  );
});
