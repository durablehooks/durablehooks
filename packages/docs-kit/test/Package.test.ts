/**
 * The kit stays a package of its own: it depends on Effect, Effect UI and
 * its highlighter, and nothing in it names the product it was made for, so
 * lifting it into a repository of its own is a move, not a rewrite. The
 * lint rule on import paths keeps the workspace out of its imports; this
 * keeps it out of its manifest and its words.
 */
import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;

test("depends only on effect, Effect UI and Prism", async () => {
  const manifest = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  ) as {
    readonly dependencies: Record<string, string>;
    readonly devDependencies: Record<string, string>;
  };
  expect(Object.keys(manifest.dependencies).sort()).toEqual([
    "@effect/ui",
    "effect",
    "prismjs",
  ]);
  for (const name of Object.keys(manifest.devDependencies)) {
    expect(name.startsWith("@durablehooks/")).toBe(false);
  }
});

test("names no product, platform or workspace package in its source", async () => {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && /\.(ts|css)$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter(
      (file) =>
        !file.includes("/node_modules/") && !file.endsWith("Package.test.ts"),
    );
  expect(files.length).toBeGreaterThan(20);
  for (const file of files) {
    const text = (await readFile(file, "utf8")).replaceAll(
      "@durablehooks/docs-kit",
      "",
    );
    const named = /durablehooks|webhook|cloudflare|alchemy|#ui\/|#lib\//i.exec(
      text,
    )?.[0];
    expect({ file, named }).toEqual({ file, named: undefined });
  }
});
