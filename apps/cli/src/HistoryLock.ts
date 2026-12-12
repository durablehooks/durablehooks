/** Serialize local history edits across CLI and MCP processes. Rename publishes
 * the owner and lock together. It cannot replace a nonempty directory, even
 * if a competing writer acquired the lock while we were checking its owner. */
import { randomUUID } from "node:crypto";
import { mkdir, readdir, rename, rm, rmdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Console, Effect, Option, Schema } from "effect";
import { problem } from "./CommandResult.ts";
import { hasCode } from "./PrivateFile.ts";

const ownerParts = [
  Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThan(0)),
  "-",
  Schema.String.check(Schema.isUUID()),
] as const;
const ownerOf = Schema.decodeUnknownOption(
  Schema.TemplateLiteralParser(ownerParts),
);
const pinOf = Schema.decodeUnknownOption(
  Schema.TemplateLiteralParser([
    Schema.String.check(Schema.isPattern(/^dev_[0-9a-f-]{36}\.json$/)),
    ".pin.",
    ...ownerParts,
  ]),
);
const owner = () => process.pid + "-" + randomUUID();
const dead = (pid: number) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return hasCode(error, "ESRCH");
  }
};

// An MCP process can outlive a permissions failure. Only retry removal of
// the exact markers whose owners finished, never another live operation's.
const pending = new Set<string>();
const remove = async (path: string) => {
  try {
    await rmdir(path);
  } catch (error) {
    if (!hasCode(error, "ENOENT")) throw error;
  }
  pending.delete(path);
};
// An empty lock can be replaced by a new writer between these removals.
const ignoreRace = (error: unknown) => {
  if (
    !hasCode(error, "ENOENT") &&
    !hasCode(error, "ENOTEMPTY") &&
    !hasCode(error, "EEXIST")
  )
    throw error;
};
const finish = (path: string, lock?: string) =>
  Effect.tryPromise(async () => {
    await remove(path);
    if (lock) await rmdir(lock).catch(ignoreRace);
  }).pipe(
    Effect.catch(() => {
      pending.add(path);
      return Console.error(
        "Local history cleanup failed. Check directory permissions. Cleanup will be retried.",
      );
    }),
  );

// If a previous result was saved but cleanup is still blocked, stop before
// contacting the handler again. Another project must remain usable.
export const retryCleanup = Effect.fn("HistoryLock.retryCleanup")(function* (
  dir: string,
) {
  if (!pending.size) return;
  const lock = join(dir, "history.lock");
  for (const path of pending) {
    const parent = dirname(path);
    if (parent !== dir && parent !== lock) continue;
    yield* Effect.tryPromise({
      try: async () => {
        await remove(path);
        if (parent === lock) await rmdir(lock).catch(ignoreRace);
      },
      catch: () =>
        problem(
          "Local history cleanup is blocked. Check directory permissions before sending.",
        ),
    });
  }
});

// Never recursively remove the shared lock. A slow reaper can only remove
// the dead writer's unique marker, then an empty directory.
const recover = async (lock: string) => {
  const [marker] = await readdir(lock);
  if (!marker) return rmdir(lock);
  const parsed = ownerOf(marker);
  const path = join(lock, marker);
  if (pending.has(path) || (Option.isSome(parsed) && dead(parsed.value[0]))) {
    await remove(path);
    await rmdir(lock);
  }
};

// Create pins under the same project lock as lookup and pruning. The lock
// can then be released during HTTP, even for two replays of the same ID.
export const pin = Effect.fn("HistoryLock.pin")(function* (
  dir: string,
  id: string,
) {
  const path = join(dir, id + ".json.pin." + owner());
  yield* Effect.tryPromise({
    try: () => mkdir(path, { mode: 0o700 }),
    catch: () => problem("Cannot reserve local delivery history."),
  });
  return finish(path);
});

export const pinned = async (dir: string) => {
  const files = new Set<string>();
  for (const name of await readdir(dir)) {
    const parsed = pinOf(name);
    if (Option.isNone(parsed)) continue;
    const [file, , pid] = parsed.value;
    const path = join(dir, name);
    if (pending.has(path) || dead(pid)) await remove(path);
    else files.add(file);
  }
  return files;
};

export const acquire = Effect.fn("HistoryLock.acquire")(function* (
  dir: string,
) {
  const lock = join(dir, "history.lock");
  const marker = owner();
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
        await recover(lock).catch(ignoreRace);
        return false;
      }
    },
    catch: () =>
      problem("Local history is unavailable. Check directory permissions."),
  });
  return yield* Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: () =>
        mkdir(join(candidate, marker), { recursive: true, mode: 0o700 }),
      catch: () =>
        problem("Local history is unavailable. Check directory permissions."),
    });
    for (let i = 0; i < 200; i++) {
      if (yield* claim) return finish(join(lock, marker), lock);
      yield* Effect.sleep("10 millis");
    }
    return yield* problem(
      "Local history is locked. Try again when the writer finishes.",
    );
  }).pipe(Effect.ensuring(cleanup));
});
