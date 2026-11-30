/**
 * Acme is a customer of the service, deployed on its own: of the
 * repository it imports only the canary contract, and does everything else
 * over HTTP, as any customer would. The lint rule on import paths keeps
 * relative imports out; this keeps the workspace's packages out of its
 * source and its manifest.
 */
import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;

const allowed = "@durablehooks/api/Canary";

/** Every module specifier a file imports or re-exports. */
const specifiers = (text: string): ReadonlyArray<string> =>
  [
    ...text.matchAll(/(?:import|export)\s[^"']*?from\s*["']([^"']+)["']/g),
    ...text.matchAll(/import\s*\(\s*["']([^"']+)["']\s*\)/g),
    ...text.matchAll(/import\s+["']([^"']+)["']/g),
  ].map((match) => match[1] ?? "");

test("its source imports nothing of the repository but the canary contract", async () => {
  const entries = await readdir(join(root, "src"), {
    recursive: true,
    withFileTypes: true,
  });
  const files = [
    ...entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
      .map((entry) => join(entry.parentPath, entry.name)),
    join(root, "acme.run.ts"),
  ];
  expect(files.length).toBeGreaterThan(20);
  for (const file of files) {
    const text = await readFile(file, "utf8");
    const ours = specifiers(text).filter(
      (specifier) =>
        specifier.startsWith("@durablehooks/") && specifier !== allowed,
    );
    expect({ file, ours }).toEqual({ file, ours: [] });
  }
});

test("it depends on no package of the repository but the API's", async () => {
  const manifest = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  ) as { readonly dependencies: Record<string, string> };
  expect(
    Object.keys(manifest.dependencies).filter((name) =>
      name.startsWith("@durablehooks/"),
    ),
  ).toEqual(["@durablehooks/api"]);
});
