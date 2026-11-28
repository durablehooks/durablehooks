/**
 * Puts the source of the libraries this project builds on into `repos/`, as
 * read-only reference for coding agents (see AGENTS.md). Each one is exactly
 * what the workspace catalog pins, so it shows the code that actually runs,
 * tests and docs included: the release tag of a pinned version, or the
 * commit a snapshot was built from.
 *
 * Each is fetched once per machine, into a cache outside any checkout, and
 * each checkout gets a copy of it without `.git`. Every worktree runs this
 * through `bun install`, so cloning per worktree would fetch the same thing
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
  /** Directory under `repos/`. */
  readonly name: string;
  /** The catalog entry that pins what is installed. */
  readonly pinnedBy: string;
  readonly url: string;
  /** What to fetch, from the catalog entry's value. */
  readonly ref: (pinned: string) => Ref;
}

/** A release tag, or one commit by its full hash. */
type Ref =
  | { readonly kind: "tag"; readonly name: string }
  | { readonly kind: "commit"; readonly sha: string };

const repos: ReadonlyArray<Repo> = [
  {
    name: "effect",
    pinnedBy: "effect",
    url: "https://github.com/Effect-TS/effect.git",
    ref: (version) => ({ kind: "tag", name: `effect@${version}` }),
  },
  {
    name: "alchemy",
    pinnedBy: "alchemy",
    url: "https://github.com/alchemy-run/alchemy.git",
    ref: (version) => ({ kind: "tag", name: `v${version}` }),
  },
  {
    // Not on npm yet: installed from a pkg.pr.new snapshot, whose address
    // ends in the full hash of the commit it was built from.
    name: "ui",
    pinnedBy: "@effect/ui",
    url: "https://github.com/Effect-TS/ui.git",
    ref: (address) => ({
      kind: "commit",
      sha: address.slice(address.lastIndexOf("@") + 1),
    }),
  },
];

const root = `${import.meta.dir}/..`;

/** One folder per repository and tag or commit, shared by every checkout. */
const cache = `${process.env["XDG_CACHE_HOME"] ?? `${homedir()}/.cache`}/durablehooks/repos`;

/**
 * Names what a tree holds: its tag, or its commit's hash. It is written
 * last into a cached tree and travels with every copy, so a folder that has
 * it is complete.
 */
const marker = ".vendored-tag";

/** What the marker says, which is also the folder's name in the cache. */
const nameOf = (ref: Ref): string => (ref.kind === "tag" ? ref.name : ref.sha);

/** A ref as a person reads it in the output: a hash is cut short. */
const shown = (ref: Ref): string =>
  ref.kind === "tag" ? ref.name : ref.sha.slice(0, 9);

const Manifest = Schema.Struct({
  workspaces: Schema.Struct({
    catalog: Schema.Record(Schema.String, Schema.String),
  }),
});

/** What the workspace catalog pins for a package: a version or an address. */
const pinned = async (name: string): Promise<string> => {
  const manifest = Schema.decodeUnknownSync(Manifest)(
    await Bun.file(`${root}/package.json`).json(),
  );
  const value = manifest.workspaces.catalog[name];
  if (value === undefined) {
    throw new Error(`${name} is not pinned in the workspace catalog`);
  }
  return value;
};

const holds = async (dir: string, ref: Ref): Promise<boolean> => {
  const file = Bun.file(`${dir}/${marker}`);
  return (await file.exists()) && (await file.text()).trim() === nameOf(ref);
};

/**
 * A folder beside `target` to build into, then rename into place, so that a
 * second install running at the same time never sees half a tree.
 */
const staging = (target: string): string =>
  `${target}.${crypto.randomUUID()}.tmp`;

/** A shallow clone of one ref into an empty folder. */
const fetchInto = async (repo: Repo, ref: Ref, dir: string): Promise<void> => {
  if (ref.kind === "tag") {
    await $`git clone --quiet --depth 1 --branch ${ref.name} -c advice.detachedHead=false ${repo.url} ${dir}`.quiet();
    return;
  }
  // A commit cannot be cloned by name, so the clone starts empty and
  // fetches just that one.
  await $`git init --quiet ${dir}`.quiet();
  await $`git -C ${dir} remote add origin ${repo.url}`.quiet();
  await $`git -C ${dir} fetch --quiet --depth 1 origin ${ref.sha}`.quiet();
  await $`git -C ${dir} -c advice.detachedHead=false checkout --quiet --force FETCH_HEAD`.quiet();
};

/** The cached tree of a ref, fetching it first if this machine has not. */
const cached = async (repo: Repo, ref: Ref): Promise<string> => {
  const dir = `${cache}/${repo.name}/${nameOf(ref)}`;
  if (await holds(dir, ref)) return dir;

  const build = staging(dir);
  await mkdir(`${cache}/${repo.name}`, { recursive: true });
  try {
    await fetchInto(repo, ref, build);
    await rm(`${build}/.git`, { recursive: true, force: true });
    await Bun.write(`${build}/${marker}`, `${nameOf(ref)}\n`);
    // Left by a run that was killed between removing and renaming.
    if (!(await holds(dir, ref)))
      await rm(dir, { recursive: true, force: true });
    await rename(build, dir);
  } catch (error) {
    // Another install may have put the same ref in place first.
    if (!(await holds(dir, ref))) throw error;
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
  const ref = repo.ref(await pinned(repo.pinnedBy));

  if (await holds(dir, ref)) {
    console.log(`repos/${repo.name}: ${shown(ref)}, up to date`);
    return;
  }
  const source = await cached(repo, ref);
  const build = staging(dir);
  await mkdir(`${root}/repos`, { recursive: true });
  try {
    await copy(source, build);
    // Also replaces a clone made before the cache, `.git` and all.
    await rm(dir, { recursive: true, force: true });
    await rename(build, dir);
  } catch (error) {
    // Another sync of this checkout may have put the same ref in place first.
    if (!(await holds(dir, ref))) throw error;
  } finally {
    await rm(build, { recursive: true, force: true });
  }
  console.log(`repos/${repo.name}: ${shown(ref)}`);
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
