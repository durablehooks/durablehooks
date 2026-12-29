/**
 * Stage dh once per version. Until a maintainer approves it, npm's public
 * registry has no record of it, so the GitHub release marks it as staged.
 */
import { $ } from "bun";

const { version } = (await Bun.file("apps/cli/package.json").json()) as {
  version: string;
};
if (!/^0\.0\.(0|[1-9]\d*)$/.test(version)) {
  throw new Error(`dh stays at 0.0.x for now, got ${version}.`);
}
const tag = `dh-v${version}`;
const directory = "apps/cli/dist-npm";

// A failed lookup must stop the release. Only a 404 means it is missing.
const exists = async (url: string, headers?: Headers) => {
  const response = await fetch(url, { headers: headers ?? new Headers() });
  if (response.status === 404) return false;
  if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
  return true;
};

if (process.env.NPM_PUBLISH !== "true") {
  await $`bun run build:dh`;
  await $`npm publish --dry-run --access public`.cwd(directory);
} else if (await exists(`https://registry.npmjs.org/durablehooks/${version}`)) {
  console.log(`durablehooks@${version} is already on npm.`);
} else {
  const { GH_TOKEN, GITHUB_SHA } = process.env;
  if (!GH_TOKEN || !GITHUB_SHA) throw new Error("Run Release dh on main.");
  const url = `https://api.github.com/repos/durablehooks/durablehooks/releases/tags/${tag}`;
  if (await exists(url, new Headers({ Authorization: `Bearer ${GH_TOKEN}` }))) {
    console.log(`${tag} is already staged. Approve it with bun stage.`);
  } else {
    await $`bun run build:dh`;
    // Approval moves the staged tag, whatever the order, so never `latest`:
    // only the promote job moves that (scripts/promote.ts).
    await $`npm stage publish . --access public --tag next`.cwd(directory);
    await $`gh release create ${tag} --title ${tag} --generate-notes --target ${GITHUB_SHA}`;
    console.log(`Staged durablehooks@${version}. Approve it with bun stage.`);
  }
}
