/**
 * What the build writes, and where: the web Worker's directory holds the
 * site's and the dashboard's files and nothing of the control plane, and
 * the admin Worker's holds the control plane's. Each Worker serves its
 * directory whole, so this is what each origin can be asked for.
 *
 * And product analytics (`src/Analytics.ts`): with no PostHog token, no
 * file carries anything of PostHog; with one, the dashboard's script does
 * and the control plane's never does.
 *
 * It builds into directories of its own, so a running stack's files are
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

/** The same build, with a PostHog project's token (a made-up one). */
const withAnalytics = mkdtempSync(join(tmpdir(), "durablehooks-build-"));
const token = "phc_madeUpForTheBuildTest";

beforeAll(
  () =>
    Promise.all([
      Build.build({ into }),
      Build.build({ into: withAnalytics, analytics: token }),
    ]),
  120_000,
);
afterAll(() => {
  rmSync(into, { recursive: true, force: true });
  rmSync(withAnalytics, { recursive: true, force: true });
});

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

  test("carries nothing of PostHog without a token", () => {
    for (const directory of [web, admin]) {
      for (const name of readdirSync(directory)) {
        const file = read(directory, name);
        if (name.endsWith(".map")) {
          // A map carries our own source, comments and all; never the SDK's.
          expect(file).not.toContain("node_modules/posthog-js");
          expect(file).not.toContain("/posthog-js@");
        } else {
          expect(file.toLowerCase()).not.toContain("posthog");
        }
      }
    }
  });

  test("with a token, puts PostHog in the dashboard's script alone", () => {
    const script = read(
      join(withAnalytics, Build.webDirectory, "assets"),
      "main.js",
    );
    expect(script).toContain(token);
    expect(script).toContain("posthog");

    const control = join(withAnalytics, Build.adminDirectory, "assets");
    for (const name of readdirSync(control)) {
      const file = read(control, name);
      expect(file).not.toContain("/posthog-js@");
      expect(file).not.toContain(token);
      if (!name.endsWith(".map")) {
        expect(file.toLowerCase()).not.toContain("posthog");
      }
    }
    // And the docs' script, which every docs page loads, has none either.
    const docs = read(
      join(withAnalytics, Build.webDirectory, "assets"),
      "docs.js",
    );
    expect(docs.toLowerCase()).not.toContain("posthog");
  });

  test("with a token, loads no script and calls no PostHog host itself", () => {
    const script = read(
      join(withAnalytics, Build.webDirectory, "assets"),
      "main.js",
    );
    // The SDK's build for strict policies has no loader at all.
    expect(script).not.toContain('createElement("script")');
    expect(script).not.toContain("importScripts");
  });
});
