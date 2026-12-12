/** Serialize local history edits across CLI and MCP processes. Rename publishes
 * the owner and lock together. It cannot replace a nonempty directory, even
 * if a competing writer acquired the lock while we were checking its owner. */
import { randomUUID } from "node:crypto";
import { mkdir, readdir, rename, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Option, Schema } from "effect";
import { problem } from "./CommandResult.ts";
import { hasCode } from "./PrivateFile.ts";

const ownerOf = Schema.decodeUnknownOption(
  Schema.TemplateLiteralParser([
    Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThan(0)),
    "-",
    Schema.String.check(Schema.isUUID()),
  ]),
);

// Never recursively remove the shared lock. A slow reaper can only remove
// the dead writer's unique marker, then an empty directory.
const release = async (lock: string, marker: string) => {
  await rmdir(join(lock, marker));
  await rmdir(lock);
};
const recover = async (lock: string) => {
  const [marker] = await readdir(lock);
  if (!marker) return rmdir(lock);
  const owner = ownerOf(marker);
  if (Option.isNone(owner)) return;
  try {
    process.kill(owner.value[0], 0);
  } catch (error) {
    if (hasCode(error, "ESRCH")) await release(lock, marker);
  }
};

export const acquire = Effect.fn("HistoryLock.acquire")(function* (
  dir: string,
) {
  const lock = join(dir, "history.lock");
  const marker = process.pid + "-" + randomUUID();
  const candidate = lock + "." + marker;
  const cleanup = Effect.promise(() =>
    rm(candidate, { recursive: true, force: true }),
  ).pipe(Effect.ignoreCause);
  const claim = Effect.tryPromise({
    try: async () => {
      try {
        await rename(candidate, lock);
        return true;
      } catch (error) {
        if (
          !hasCode(error, "ENOTEMPTY") &&
          !hasCode(error, "EEXIST") &&
          !hasCode(error, "EPERM")
        )
          throw error;
        await recover(lock).catch((race: unknown) => {
          if (
            !hasCode(race, "ENOENT") &&
            !hasCode(race, "ENOTEMPTY") &&
            !hasCode(race, "EEXIST")
          )
            throw race;
        });
        return false;
      }
    },
    catch: () =>
      problem(
        "Handler contacted but history is unavailable. Check before retrying.",
      ),
  });
  return yield* Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: () =>
        mkdir(join(candidate, marker), { recursive: true, mode: 0o700 }),
      catch: () =>
        problem(
          "Handler contacted but history is unavailable. Check before retrying.",
        ),
    });
    for (let i = 0; i < 200; i++) {
      if (yield* claim)
        return Effect.promise(() => release(lock, marker)).pipe(
          Effect.ignoreCause,
        );
      yield* Effect.sleep("10 millis");
    }
    return yield* problem(
      "Handler contacted but history is locked. Check the delivery before retrying.",
    );
  }).pipe(Effect.ensuring(cleanup));
});
