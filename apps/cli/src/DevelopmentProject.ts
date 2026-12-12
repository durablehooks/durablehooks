/** Find the closest user-selected session above a command. A repository
 * cannot select a handler by checking in its own session file. */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { PresetName } from "@durablehooks/signatures/domain/Presets";
import { Effect, Schema } from "effect";
import { directory } from "./Credentials.ts";
import { problem } from "./CommandResult.ts";

const location = (config: string, root: string) => ({
  root,
  folder: join(
    config,
    "development",
    createHash("sha256").update(root).digest("hex"),
  ),
});
export const here = Effect.map(directory, (config) =>
  location(config, process.cwd()),
);
export const nearest = Effect.gen(function* () {
  const config = yield* directory;
  return yield* Effect.tryPromise({
    try: async () => {
      let root = process.cwd();
      for (;;) {
        const candidate = location(config, root);
        try {
          const raw = await readFile(
            join(candidate.folder, "session.json"),
            "utf8",
          );
          return { ...candidate, raw };
        } catch (error) {
          if (!(
            error instanceof Error &&
            "code" in error &&
            error.code === "ENOENT"
          ))
            throw error;
        }
        const parent = dirname(root);
        if (parent === root)
          return { ...location(config, process.cwd()), raw: undefined };
        root = parent;
      }
    },
    catch: () => problem("Cannot check for a local development session."),
  });
});

const loopback = Schema.String.check(
  Schema.makeFilter(
    (raw) => {
      if (!URL.canParse(raw)) return false;
      const u = new URL(raw);
      return (
        u.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) &&
        !u.username &&
        !u.password &&
        !u.hash &&
        !u.search
      );
    },
    { expected: "HTTP loopback URL without credentials, query or fragment" },
  ),
);
export const Session = Schema.Struct({
  source: SourceName,
  to: loopback,
  preset: Schema.NullOr(PresetName),
});
export type Session = typeof Session.Type;

export const current = Effect.gen(function* () {
  const { raw, folder, root } = yield* nearest;
  if (raw === undefined) return undefined;
  const session = yield* Schema.decodeUnknownEffect(
    Schema.fromJsonString(Session),
  )(raw).pipe(
    Effect.mapError(() =>
      problem("Invalid development session. Run dh dev again."),
    ),
  );
  return { folder, root, session };
});
export type Active = NonNullable<Effect.Success<typeof current>>;
