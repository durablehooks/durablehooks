import { describe, expect } from "bun:test";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { it } from "@durablehooks/testing/it";
import { Effect } from "effect";
import { defineConfig } from "../src/config.ts";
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
});
