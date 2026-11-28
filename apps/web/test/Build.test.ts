/**
 * What the build writes, and where: the web Worker's directory holds the
 * site's and the dashboard's files and nothing of the control plane, and
 * the admin Worker's holds the control plane's. Each Worker serves its
 * directory whole, so this is what each origin can be asked for.
 *
 * It builds into a directory of its own, so a running stack's files are
 * never touched.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Build from "../src/Build.ts";

const into = mkdtempSync(join(tmpdir(), "durablehooks-build-"));
const web = join(into, Build.webDirectory, "assets");
const admin = join(into, Build.adminDirectory, "assets");

beforeAll(() => Build.build({ into }), 60_000);
afterAll(() => rmSync(into, { recursive: true, force: true }));

const read = (directory: string, name: string) =>
  readFileSync(join(directory, name), "utf8");

describe("the build", () => {
  test("writes the site's and the dashboard's files for the web Worker", () => {
    expect(readdirSync(web).sort()).toEqual([
      "docs-search.json",
      "docs.js",
      "docs.js.map",
      "main.css",
      "main.js",
      "main.js.map",
    ]);
  });

  test("writes the control plane's files for the admin Worker, apart", () => {
    expect(readdirSync(admin).sort()).toEqual([
      "admin.css",
      "admin.js",
      "admin.js.map",
    ]);
  });

  test("puts nothing of the control plane where the public origin serves", () => {
    // The admin contract's name, and the control plane's own words, in
    // none of the files the web Worker serves.
    for (const name of readdirSync(web)) {
      const file = read(web, name);
      for (const marker of [
        "durablehooks-admin",
        "Sign in to the control plane",
      ]) {
        expect(file).not.toContain(marker);
      }
      expect(file).not.toContain("src/admin/");
    }
    // And the control plane's script is the one that has them.
    expect(read(admin, "admin.js")).toContain("Sign in to the control plane");
  });

  test("gives the control plane the same stylesheet", () => {
    expect(read(admin, "admin.css")).toBe(read(web, "main.css"));
  });
});
