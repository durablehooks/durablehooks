/**
 * Clones the source of the libraries this project builds on into `repos/`, as
 * read-only reference for coding agents (see AGENTS.md). Each one is a shallow
 * clone of exactly what the workspace catalog pins, so it shows the code that
 * actually runs, tests and docs included: the release tag of a pinned
 * version, or the commit a snapshot was built from.
 *
 * `repos/` is gitignored, and `.ignore` puts it back in reach of ripgrep, the
 * search most agents use. `bun install` runs this through `prepare`; it does
 * nothing in CI and, run that way, warns instead of failing when offline.
 */
import { $ } from "bun";
import { Schema } from "effect";

interface Repo {
  /** Directory under `repos/`. */
  readonly name: string;
  /** The catalog entry that pins what is installed. */
  readonly pinnedBy: string;
  readonly url: string;
  /** What to check out, from the catalog entry's value. */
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

const Manifest = Schema.Struct({
  workspaces: Schema.Struct({
    catalog: Schema.Record(Schema.String, Schema.String),
  }),
});

/** What the workspace catalog pins for a package: a version or an address. */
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

/** The tags on HEAD: both projects release every package from one commit. */
const headTags = async (dir: string): Promise<ReadonlyArray<string>> => {
  const result = await $`git -C ${dir} tag --points-at HEAD`.nothrow().quiet();
  return result.exitCode === 0 ? result.text().split("\n").filter(Boolean) : [];
};

/** The commit HEAD is at, or nothing when the directory is not a clone. */
const headCommit = async (dir: string): Promise<string | undefined> => {
  const result = await $`git -C ${dir} rev-parse HEAD`.nothrow().quiet();
  return result.exitCode === 0 ? result.text().trim() : undefined;
};

const syncTag = async (repo: Repo, dir: string, tag: string): Promise<void> => {
  const cloned = await Bun.file(`${dir}/.git/HEAD`).exists();
  const tags = cloned ? await headTags(dir) : [];

  if (tags.includes(tag)) {
    console.log(`repos/${repo.name}: ${tag}, up to date`);
    return;
  }
  if (!cloned) {
    await $`git clone --quiet --depth 1 --branch ${tag} -c advice.detachedHead=false ${repo.url} ${dir}`.quiet();
  } else {
    await $`git -C ${dir} fetch --quiet --depth 1 origin tag ${tag}`.quiet();
    await $`git -C ${dir} -c advice.detachedHead=false checkout --quiet --force ${tag}`.quiet();
  }
  console.log(`repos/${repo.name}: ${tag}`);
};

const syncCommit = async (
  repo: Repo,
  dir: string,
  sha: string,
): Promise<void> => {
  if ((await headCommit(dir)) === sha) {
    console.log(`repos/${repo.name}: ${sha.slice(0, 9)}, up to date`);
    return;
  }
  // A commit cannot be cloned by name, so the clone starts empty and
  // fetches just that one.
  if (!(await Bun.file(`${dir}/.git/HEAD`).exists())) {
    await $`git init --quiet ${dir}`.quiet();
    await $`git -C ${dir} remote add origin ${repo.url}`.quiet();
  }
  await $`git -C ${dir} fetch --quiet --depth 1 origin ${sha}`.quiet();
  await $`git -C ${dir} -c advice.detachedHead=false checkout --quiet --force FETCH_HEAD`.quiet();
  console.log(`repos/${repo.name}: ${sha.slice(0, 9)}`);
};

const sync = async (repo: Repo): Promise<void> => {
  const dir = `${root}/repos/${repo.name}`;
  const ref = repo.ref(await pinnedVersion(repo.pinnedBy));
  await (ref.kind === "tag"
    ? syncTag(repo, dir, ref.name)
    : syncCommit(repo, dir, ref.sha));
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
