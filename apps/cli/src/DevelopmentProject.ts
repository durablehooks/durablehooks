/** Find the closest user-selected session above a command. A repository
 * cannot select a handler by checking in its own session file.
 *
 * A session holds one loopback target per source, so one app can take
 * Stripe on one route and a custom sender on another. A single target is
 * stored in its original shape, which earlier versions of dh still read;
 * several are stored as `{ targets }`. */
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
/** One selected handler: where a source's local deliveries go and how they
 * are signed. */
export const Session = Schema.Struct({
  source: SourceName,
  to: loopback,
  preset: Schema.NullOr(PresetName),
});
export type Session = typeof Session.Type;

const Stored = Schema.Union([
  Session,
  Schema.Struct({
    targets: Schema.Array(Session).check(
      Schema.isMinLength(1),
      Schema.makeFilter(
        (targets) =>
          new Set(targets.map((t) => t.source)).size === targets.length,
        { expected: "one target per source" },
      ),
    ),
  }),
]);
const decodeStored = Schema.decodeUnknownEffect(Schema.fromJsonString(Stored));

/** The targets a session file holds, in the order they were first selected. */
export const parse = (raw: string, root: string) =>
  decodeStored(raw).pipe(
    Effect.map((stored) => ("targets" in stored ? stored.targets : [stored])),
    Effect.mapError(() => unreadable(root)),
  );
/** What to write for these targets: the original shape for one. */
export const stored = (targets: ReadonlyArray<Session>) =>
  targets.length === 1 ? targets[0] : { targets };

export const unreadable = (root: string) =>
  problem(
    "The local development session for " +
      root +
      " is unreadable. Run dh dev --stop to clear it, then select each handler again with dh dev <source> --to <address>.",
  );

/** A project with its selected targets. */
export interface Project {
  readonly folder: string;
  readonly root: string;
  readonly targets: ReadonlyArray<Session>;
}
/** A project bound to the one target a command sends to. */
export interface Active {
  readonly folder: string;
  readonly root: string;
  readonly session: Session;
}

export const current = Effect.gen(function* () {
  const { raw, folder, root } = yield* nearest;
  if (raw === undefined) return undefined;
  const targets = yield* parse(raw, root);
  const project: Project = { folder, root, targets };
  return project;
});

/** A handler address as people type it, for recovery commands. */
export const address = (to: string) => {
  const u = new URL(to);
  return u.host + u.pathname;
};
// A path may hold characters a shell reads, such as ' & ; or IPv6 brackets.
const shellWord = (word: string) =>
  /^[\w@%+=:,./-]+$/.test(word)
    ? word
    : "'" + word.replaceAll("'", "'\\''") + "'";
/** The command that selects this target again, or with `<address>` when
 * there is none yet. */
export const selectCommand = (target: {
  readonly source: string;
  readonly to: string | undefined;
  readonly preset: string | null;
}) =>
  "dh dev " +
  target.source +
  (target.preset !== null && target.preset !== target.source
    ? " --as " + target.preset
    : "") +
  " --to " +
  (target.to === undefined ? "<address>" : shellWord(address(target.to)));
const sources = (project: Project) =>
  project.targets.map((t) => t.source).join(", ");

/** The project's target for this source, or the only one when none is named. */
export const bind = Effect.fn("DevelopmentProject.bind")(function* (
  project: Project,
  source?: string,
) {
  if (source === undefined) {
    const [only, ...others] = project.targets;
    if (only && others.length === 0)
      return { folder: project.folder, root: project.root, session: only };
    return yield* problem(
      "Choose a source. Local targets: " + sources(project) + ".",
    );
  }
  const session = project.targets.find((t) => t.source === source);
  if (session) return { folder: project.folder, root: project.root, session };
  return yield* problem(
    "No local target for " +
      source +
      ". Local targets: " +
      sources(project) +
      ". Add it with dh dev " +
      source +
      " --to localhost:3000/webhooks, or use --hosted -e <environment>.",
  );
});
