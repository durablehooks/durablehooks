/**
 * The thin part of the build: read every `.md` file under a content
 * directory, compile them (`Compile.ts`), and write the manifest where the
 * host's server can import it. It uses `node:fs`, so it runs in a build
 * script under Node or Bun, and nothing a server or browser loads imports
 * it.
 */
import { readdir, readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { Effect } from "effect";
import { compile, type CompileError, type Source } from "./Compile.ts";
import { encode, type Manifest } from "./Manifest.ts";
import type { SiteDefinition } from "./Site.ts";

/** Every `.md` file under `directory`, by its path relative to it, sorted. */
export const readSources = (
  directory: string,
): Effect.Effect<ReadonlyArray<Source>> =>
  Effect.promise(async () => {
    const entries = await readdir(directory, {
      recursive: true,
      withFileTypes: true,
    });
    const files = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .map((entry) => join(entry.parentPath, entry.name))
      .sort();
    return Promise.all(
      files.map(async (path) => ({
        file: relative(directory, path).split(sep).join("/"),
        text: await readFile(path, "utf8"),
      })),
    );
  });

/** The manifest of the site whose pages are under `directory`. */
export const compileDirectory = (
  site: typeof SiteDefinition.Encoded,
  directory: string,
): Effect.Effect<Manifest, CompileError> =>
  Effect.flatMap(readSources(directory), (sources) => compile(site, sources));

/** Writes a manifest as JSON, making its directory if need be. */
export const writeManifest = (
  manifest: Manifest,
  file: string,
): Effect.Effect<void> =>
  Effect.promise(async () => {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, `${JSON.stringify(encode(manifest))}\n`);
  });
