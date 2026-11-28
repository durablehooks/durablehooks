/**
 * Puts the source of the libraries this project builds on into `repos/`, as
 * read-only reference for coding agents (see AGENTS.md). Each one is the
 * release tag that matches the version pinned in the workspace catalog, so it
 * shows the code that actually runs, tests and docs included.
 *
 * A tag is cloned once per machine, into a cache outside any checkout, and
 * each checkout gets a copy of it without `.git`. Every worktree runs this
 * through `bun install`, so cloning per worktree would fetch the same tag
 * again each time; on APFS and other copy-on-write file systems the copy is
 * a clone of the files and costs no disk. Leaving out `.git` also keeps the
 * copies from being nested repositories: tools that treat one as part of the
 * project (T3 Code gives each a worktree and initialises its submodules,
 * 1.6 GB for Alchemy) leave a plain folder alone. The clones are shallow, so
 * no history is lost.
 *
 * `repos/` is gitignored, and `.ignore` puts it back in reach of ripgrep, the
 * search most agents use. `bun install` runs this through `prepare`; it does
 * nothing in CI and, run that way, warns instead of failing when offline.
 */
import { mkdir, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { $ } from "bun";
import { Schema } from "effect";

interface Repo {
  /** Directory under `repos/`, and the catalog entry that pins the version. */
  readonly name: string;
  readonly url: string;
  readonly tag: (version: string) => string;
}

const repos: ReadonlyArray<Repo> = [
  {
    name: "effect",
    url: "https://github.com/Effect-TS/effect.git",
    tag: (version) => `effect@${version}`,
  },
  {
    name: "alchemy",
    url: "https://github.com/alchemy-run/alchemy.git",
    tag: (version) => `v${version}`,
  },
];

const root = `${import.meta.dir}/..`;

/** One folder per repository and tag, shared by every checkout. */
const cache = `${process.env["XDG_CACHE_HOME"] ?? `${homedir()}/.cache`}/durablehooks/repos`;

/**
 * Names the tag a tree holds. It is written last into a cached tree and
 * travels with every copy, so a folder that has it is complete.
 */
const marker = ".vendored-tag";

const Manifest = Schema.Struct({
  workspaces: Schema.Struct({
    catalog: Schema.Record(Schema.String, Schema.String),
  }),
});

/** The exact version the workspace catalog pins for a package. */
const pinnedVersion = async (name: string): Promise<string> => {
  const manifest = Schema.decodeUnknownSync(Manifest)(
    await Bun.file(`${root}/package.json`).json(),
  );
  const version = manifest.workspaces.catalog[name];
  if (version === undefined) {
    throw new Error(`${name} is not pinned in the workspace catalog`);
  }
  return version;
};

const holds = async (dir: string, tag: string): Promise<boolean> => {
  const file = Bun.file(`${dir}/${marker}`);
  return (await file.exists()) && (await file.text()).trim() === tag;
};

/**
 * A folder beside `target` to build into, then rename into place, so that a
 * second install running at the same time never sees half a tree.
 */
const staging = (target: string): string =>
  `${target}.${crypto.randomUUID()}.tmp`;

/** The cached tree of a tag, cloning it first if this machine has not. */
const cached = async (repo: Repo, tag: string): Promise<string> => {
  const dir = `${cache}/${repo.name}/${tag}`;
  if (await holds(dir, tag)) return dir;

  const build = staging(dir);
  await mkdir(`${cache}/${repo.name}`, { recursive: true });
  try {
    await $`git clone --quiet --depth 1 --branch ${tag} -c advice.detachedHead=false ${repo.url} ${build}`.quiet();
    await rm(`${build}/.git`, { recursive: true, force: true });
    await Bun.write(`${build}/${marker}`, `${tag}\n`);
    // Left by a run that was killed between removing and renaming.
    if (!(await holds(dir, tag)))
      await rm(dir, { recursive: true, force: true });
    await rename(build, dir);
  } catch (error) {
    // Another install may have put the same tag in place first.
    if (!(await holds(dir, tag))) throw error;
  } finally {
    await rm(build, { recursive: true, force: true });
  }
  return dir;
};

/** Copies a tree, as a copy-on-write clone where the file system can. */
const copy = async (from: string, to: string): Promise<void> => {
  const clone =
    process.platform === "darwin"
      ? await $`cp -cR ${from} ${to}`.nothrow().quiet()
      : await $`cp -R --reflink=auto ${from} ${to}`.nothrow().quiet();
  if (clone.exitCode === 0) return;
  await rm(to, { recursive: true, force: true });
  await $`cp -R ${from} ${to}`.quiet();
};

const sync = async (repo: Repo): Promise<void> => {
  const dir = `${root}/repos/${repo.name}`;
  const tag = repo.tag(await pinnedVersion(repo.name));

  if (await holds(dir, tag)) {
    console.log(`repos/${repo.name}: ${tag}, up to date`);
    return;
  }
  const source = await cached(repo, tag);
  const build = staging(dir);
  await mkdir(`${root}/repos`, { recursive: true });
  try {
    await copy(source, build);
    // Also replaces a clone made before the cache, `.git` and all.
    await rm(dir, { recursive: true, force: true });
    await rename(build, dir);
  } catch (error) {
    // Another sync of this checkout may have put the same tag in place first.
    if (!(await holds(dir, tag))) throw error;
  } finally {
    await rm(build, { recursive: true, force: true });
  }
  console.log(`repos/${repo.name}: ${tag}`);
};

if (process.env["CI"]) {
  console.log("sync-repos: skipped in CI");
} else {
  const fromInstall = process.env["npm_lifecycle_event"] === "prepare";
  for (const repo of repos) {
    try {
      await sync(repo);
    } catch (error) {
      const message =
        error instanceof $.ShellError
          ? error.stderr.toString().trim()
          : String(error);
      console.warn(`sync-repos: could not sync repos/${repo.name}: ${message}`);
      if (!fromInstall) process.exitCode = 1;
    }
  }
}
