/**
 * Clones the source of the libraries this project builds on into `repos/`, as
 * read-only reference for coding agents (see AGENTS.md). Each one is a shallow
 * clone of the release tag that matches the version pinned in the workspace
 * catalog, so it shows the code that actually runs, tests and docs included.
 *
 * `repos/` is gitignored, and `.ignore` puts it back in reach of ripgrep, the
 * search most agents use. `bun install` runs this through `prepare`; it does
 * nothing in CI and, run that way, warns instead of failing when offline.
 */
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

/** The tags on HEAD: both projects release every package from one commit. */
const headTags = async (dir: string): Promise<ReadonlyArray<string>> => {
  const result = await $`git -C ${dir} tag --points-at HEAD`.nothrow().quiet();
  return result.exitCode === 0 ? result.text().split("\n").filter(Boolean) : [];
};

const sync = async (repo: Repo): Promise<void> => {
  const dir = `${root}/repos/${repo.name}`;
  const tag = repo.tag(await pinnedVersion(repo.name));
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
