/**
 * Where the API says ingest is: what the stack bound, and nothing else.
 */
import { describe, expect } from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { it } from "@durablehooks/testing/it";
import { Effect, Option } from "effect";
import * as IngestOrigin from "../src/IngestOrigin.ts";

const originIn = (env: Record<string, unknown>) =>
  IngestOrigin.ingestOrigin.pipe(
    Effect.provideService(Cloudflare.Workers.WorkerEnvironment, env),
  );

describe("IngestOrigin", () => {
  it.effect("is what the stack bound, without a slash", () =>
    Effect.gen(function* () {
      expect(
        yield* originIn({
          [IngestOrigin.bindingName]: "https://ingest.example.workers.dev/",
        }),
      ).toEqual(Option.some("https://ingest.example.workers.dev"));
      expect(
        yield* originIn({
          [IngestOrigin.bindingName]: "http://localhost:4600",
        }),
      ).toEqual(Option.some("http://localhost:4600"));
    }),
  );

  it.effect(
    "is unknown while the stack is planned, whatever the shell says",
    () =>
      Effect.gen(function* () {
        expect(yield* originIn({})).toEqual(Option.none());
        // An address variable a person might set, or the domain, is not it.
        expect(
          yield* originIn({
            DURABLEHOOKS_INGEST_ADDRESS: "https://elsewhere.example",
            DURABLEHOOKS_DOMAIN: "hooks.example.com",
          }),
        ).toEqual(Option.none());
      }),
  );
});
