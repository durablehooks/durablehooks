import { describe, expect } from "bun:test";
import {
  EnvironmentId,
  local as localEnvironment,
} from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { Effect, Exit, Layer, Option } from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import { clientFor } from "../src/Dh.ts";
import * as Ingest from "../src/Ingest.ts";

const environmentId = EnvironmentId.make("env_01M8F0TE5CYABT9AWXMDS4RYV2");

/** An API that answers the directory with `answer`, or not at all. */
const api = (answer: "nothing" | { readonly slug: string }) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      answer === "nothing"
        ? Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({ request }),
            }),
          )
        : Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json({
                id: environmentId,
                workspaceId: "org_acme",
                slug: answer.slug,
                name: "staging",
                createdAt: "2026-11-28T12:00:00.000Z",
              }),
            ),
          ),
    ),
  );

const addressOf = (
  answer: "nothing" | { readonly slug: string },
  id: EnvironmentId,
  local: boolean,
) =>
  Effect.gen(function* () {
    const client = yield* clientFor("http://api.example.com", Option.none());
    return yield* Ingest.addressOf(client, id, local);
  }).pipe(Effect.provide(api(answer)), Effect.exit);

describe("Ingest.addressOf", () => {
  it.effect("is the environment's slug, wherever there is one", () =>
    Effect.gen(function* () {
      const slug = { slug: "k3v8q2z5x7w9" };
      expect(yield* addressOf(slug, environmentId, false)).toEqual(
        Exit.succeed("k3v8q2z5x7w9"),
      );
      expect(yield* addressOf(slug, environmentId, true)).toEqual(
        Exit.succeed("k3v8q2z5x7w9"),
      );
    }),
  );

  it.effect(
    "on the local stack, with no directory, is `local` or the identifier",
    () =>
      Effect.gen(function* () {
        expect(yield* addressOf("nothing", localEnvironment, true)).toEqual(
          Exit.succeed("local"),
        );
        expect(yield* addressOf("nothing", environmentId, true)).toEqual(
          Exit.succeed(environmentId),
        );
      }),
  );

  it.effect(
    "anywhere else, a directory that cannot be read fails, rather than guess",
    () =>
      Effect.gen(function* () {
        const exit = yield* addressOf("nothing", environmentId, false);
        expect(Exit.isFailure(exit)).toBe(true);
        expect(String(exit)).toContain("Transport error");
      }),
  );
});
