import { describe, expect } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { ConfigProvider, Effect, FileSystem, flow, Path } from "effect";
import * as Credentials from "../src/Credentials.ts";

const hosted = "https://api.example.com";
const production = EnvironmentId.make("env_01M8F0TE5CYABT9AWXMDS4RYV2");

/** Runs with the credentials file in a directory of its own. */
const inTempDirectory = <A, E>(
  body: (
    file: string,
  ) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped();
    return yield* body(path.join(directory, "credentials.json")).pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({ DURABLEHOOKS_CONFIG_DIR: directory }),
      ),
    );
  }).pipe(Effect.provide(BunServices.layer));

describe("Credentials", () => {
  it.live("reads a file written before current API and selection existed", () =>
    inTempDirectory((file) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(
          file,
          JSON.stringify({
            sessions: {
              [hosted]: { token: "session-token", email: "owner@example.com" },
            },
          }),
        );

        expect(yield* Credentials.load).toEqual({
          sessions: {
            [hosted]: { token: "session-token", email: "owner@example.com" },
          },
        });
      }),
    ),
  );

  it.live(
    "keeps the current API and the selection, readable only by its owner",
    () =>
      inTempDirectory((file) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          yield* Credentials.modify(
            flow(
              Credentials.withSession(hosted, {
                token: "session-token",
                email: "owner@example.com",
              }),
              Credentials.withEnvironment(hosted, production),
              Credentials.withCurrent(hosted),
            ),
          );

          expect(yield* Credentials.load).toEqual({
            current: hosted,
            sessions: {
              [hosted]: {
                token: "session-token",
                email: "owner@example.com",
                environment: production,
              },
            },
          });
          expect((yield* fs.stat(file)).mode & 0o777).toBe(0o600);
        }),
      ),
  );

  it.live("going local keeps the session; signing out forgets it", () =>
    inTempDirectory(() =>
      Effect.gen(function* () {
        const session = { token: "session-token", email: "owner@example.com" };
        yield* Credentials.modify(
          flow(
            Credentials.withSession(hosted, session),
            Credentials.withCurrent(hosted),
          ),
        );

        const local = yield* Credentials.modify(
          Credentials.withCurrent(Credentials.localStack),
        );
        const signedOut = yield* Credentials.modify(
          flow(
            Credentials.withCurrent(hosted),
            Credentials.withoutSession(hosted),
          ),
        );

        expect(local).toEqual({
          current: "local",
          sessions: { [hosted]: session },
        });
        expect(signedOut).toEqual({ sessions: {} });
        expect(yield* Credentials.load).toEqual({ sessions: {} });
      }),
    ),
  );

  it.live("a missing or broken file is nothing stored", () =>
    inTempDirectory((file) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const missing = yield* Credentials.load;
        yield* fs.writeFileString(file, "{ not json");
        const broken = yield* Credentials.load;

        expect(missing).toEqual(Credentials.empty);
        expect(broken).toEqual(Credentials.empty);
      }),
    ),
  );

  it.live(
    "a file it cannot read is read as nothing, and never written over",
    () =>
      inTempDirectory((file) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          // As a newer dh might write it: a shape this one does not know.
          const newer = JSON.stringify({
            version: 2,
            sessions: { [hosted]: { tokens: ["a", "b"] } },
          });
          for (const text of [newer, "{ not json"]) {
            yield* fs.writeFileString(file, text);

            expect(yield* Credentials.load).toEqual(Credentials.empty);
            const refused = yield* Credentials.modify(
              Credentials.withCurrent(hosted),
            ).pipe(Effect.flip);
            expect(refused._tag).toBe("CredentialsUnreadable");
            expect(refused.message).toContain(file);
            expect(refused.message).toContain("Update dh");
            expect(yield* fs.readFileString(file)).toBe(text);
          }
        }),
      ),
  );
});
