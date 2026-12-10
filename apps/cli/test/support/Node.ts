/**
 * The Node a test runs `dh` with, or why there is none, shared by the test
 * of `dh` on Node (`Node.test.ts`) and of the package npm would install
 * (`Package.test.ts`).
 *
 * It needs Node 22.18 or later, the first to strip a `.ts` config file's
 * types without a flag. Without one a test skips and says so; with
 * `DURABLEHOOKS_REQUIRE_NODE=1`, as CI sets, it fails instead.
 */
import { dirname } from "node:path";

/** Node strips a `.ts` file's types without a flag from 22.18 on. */
export const minimum = [22, 18] as const;

export type Found =
  | {
      readonly _tag: "Found";
      readonly path: string;
      /** Its `npm`, beside it, if it has one. */
      readonly npm: string | undefined;
    }
  | { readonly _tag: "Missing"; readonly why: string };

/**
 * The Node on the PATH, or why there is none to use. Bun puts a `node` of
 * its own on the PATH of what it runs when there is no other, which says it
 * is Node: it is asked whether it is Bun, so it is never taken for one.
 */
export const findNode = (): Found => {
  const path = Bun.which("node");
  if (path === null) {
    return { _tag: "Missing", why: "there is none" };
  }
  const answer = Bun.spawnSync([
    path,
    "-p",
    "JSON.stringify([process.versions.node, process.versions.bun ?? null, process.execPath])",
  ]);
  const [node, bun, executable] = JSON.parse(
    answer.stdout.toString() || "[null, null, null]",
  ) as [string | null, string | null, string | null];
  if (bun !== null) {
    return { _tag: "Missing", why: `${path} is Bun ${bun}` };
  }
  const found = /^(\d+)\.(\d+)\./.exec(node ?? "");
  if (found === null) {
    return { _tag: "Missing", why: `${path} did not say its version` };
  }
  const [major, minor] = [Number(found[1]), Number(found[2])];
  if (major < minimum[0] || (major === minimum[0] && minor < minimum[1])) {
    return { _tag: "Missing", why: `${path} is Node ${node}` };
  }
  const real = executable ?? path;
  const npm = Bun.which("npm", { PATH: dirname(real) }) ?? Bun.which("npm");
  return { _tag: "Found", path: real, npm: npm ?? undefined };
};

/** Whether a missing Node fails the test rather than skipping it. */
export const required = process.env["DURABLEHOOKS_REQUIRE_NODE"] === "1";

/** A PATH that finds this Node first, as `#!/usr/bin/env node` will. */
export const pathWith = (node: string): string =>
  [dirname(node), process.env["PATH"] ?? ""].join(":");

export const sentence = (what: string, why: string) =>
  `Skipping ${what}: it needs Node ${minimum.join(".")} or later on the PATH, and ${why}.`;
