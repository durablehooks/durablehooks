/**
 * The build's file system part, against a folder of its own: which files
 * it reads and how it names them, and that the manifest it writes is the
 * one it compiled, in a folder it makes.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import {
  compileDirectory,
  readSources,
  writeManifest,
} from "../src/Directory.ts";
import * as Manifest from "../src/Manifest.ts";
import { manifest, site, sources } from "./fixtures.ts";

let root = "";
const content = () => join(root, "content");

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "docs-kit-directory-"));
  for (const source of sources) {
    const path = join(content(), source.file);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, source.text);
  }
  // Not pages: another kind of file, and a folder named like a page.
  await writeFile(join(content(), "notes.txt"), "not a page");
  await mkdir(join(content(), "folder.md"), { recursive: true });
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("reading a content directory", () => {
  test("reads every .md file under it, named from it with /, sorted", async () => {
    const read = await Effect.runPromise(readSources(content()));

    expect(read.map((each) => each.file)).toEqual([
      "guides/setup.md",
      "index.md",
      "reference.md",
    ]);
    for (const each of read) {
      expect(each.text).toBe(
        sources.find((source) => source.file === each.file)?.text ?? "",
      );
    }
  });

  test("compiles to the manifest its sources compile to", async () => {
    expect(await Effect.runPromise(compileDirectory(site, content()))).toEqual(
      manifest,
    );
  });
});

describe("writing a manifest", () => {
  test("makes its folder, and writes what decodes to the same manifest", async () => {
    const file = join(root, "generated", "deep", "manifest.json");
    await Effect.runPromise(writeManifest(manifest, file));

    const text = await readFile(file, "utf8");
    expect(text.endsWith("\n")).toBe(true);
    expect(Manifest.decode(JSON.parse(text))).toEqual(manifest);
  });
});
