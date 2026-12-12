/** Find the closest user-selected session above a command. A repository
 * cannot select a handler by checking in its own session file. */
import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Effect } from "effect";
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
          await stat(join(candidate.folder, "session.json"));
          return candidate;
        } catch (error) {
          if (!(
            error instanceof Error &&
            "code" in error &&
            error.code === "ENOENT"
          ))
            throw error;
        }
        const parent = dirname(root);
        if (parent === root) return location(config, process.cwd());
        root = parent;
      }
    },
    catch: () => problem("Cannot check for a local development session."),
  });
});
