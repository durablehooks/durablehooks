/**
 * The browser script stays small and stays the kit's: it imports the
 * kit's pure search and nothing else, and that imports nothing at run
 * time.
 */
import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";

const importsOf = async (file: string) =>
  Array.from(
    (await readFile(new URL(file, import.meta.url), "utf8")).matchAll(
      /^import\s+(type\s+)?[^;]*?from\s+"([^"]+)"/gms,
    ),
    (match) => ({ type: match[1] !== undefined, from: match[2] }),
  );

test("the script imports only the kit's search", async () => {
  expect(await importsOf("../src/client/docs.ts")).toEqual([
    { type: false, from: "../Search.ts" },
  ]);
});

test("the search imports nothing at run time", async () => {
  for (const each of await importsOf("../src/Search.ts")) {
    expect(each.type).toBe(true);
  }
});

test("the script bundles small", async () => {
  const built = await Bun.build({
    entrypoints: [new URL("../src/client/docs.ts", import.meta.url).pathname],
    target: "browser",
    minify: true,
  });
  expect(built.success).toBe(true);
  const code = await built.outputs[0]?.text();
  expect(code).not.toContain("effect");
  expect(Bun.gzipSync(new TextEncoder().encode(code)).byteLength).toBeLessThan(
    6 * 1024,
  );
});
