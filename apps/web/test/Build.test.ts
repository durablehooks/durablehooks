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
import {
  mkdirSync,
  writeFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import * as Build from "../src/Build.ts";

const into = mkdtempSync(join(tmpdir(), "durablehooks-build-"));
const web = join(into, Build.webDirectory, "assets");
const admin = join(into, Build.adminDirectory, "assets");

/** The same build, with a PostHog project's token (a made-up one). */
const withAnalytics = mkdtempSync(join(tmpdir(), "durablehooks-build-"));
const token = "phc_madeUpForTheBuildTest";

beforeAll(() => {
  // A local build can switch from an enabled project back to no token.
  mkdirSync(web, { recursive: true });
  for (const suffix of ["", ".map"])
    writeFileSync(join(web, "siteAnalytics.js" + suffix), token);
  return Promise.all([
    Build.build({ into }),
    Build.build({ into: withAnalytics, analytics: token }),
  ]);
}, 120_000);
afterAll(() => {
  rmSync(into, { recursive: true, force: true });
  rmSync(withAnalytics, { recursive: true, force: true });
});

const read = (directory: string, name: string) =>
  readFileSync(join(directory, name), "utf8");

describe("the build", () => {
  test("quickstart includes both guides’ prompts without a network request or analytics", () => {
    const script = read(
      join(withAnalytics, Build.webDirectory, "assets"),
      "quickstart.js",
    );
    expect(script).toContain("Help me receive webhooks");
    expect(script).toContain("Help me publish webhooks");
    expect(script).not.toContain("fetch(");
    expect(script).not.toContain(token);
  });
  test("writes the site's and the dashboard's files for the web Worker", () => {
    expect(readdirSync(web).sort()).toEqual([
      "apple-touch-icon.png",
      "docs-search.json",
      "docs.js",
      "docs.js.map",
      "inbox.js",
      "inbox.js.map",
      "main.css",
      "main.js",
      "main.js.map",
      "orbit.svg",
      "quickstart.js",
      "quickstart.js.map",
      "social.png",
      "tools.js",
      "tools.js.map",
      "webhook-flow.svg",
    ]);
    expect(read(web, "webhook-flow.svg")).toContain(
      "prefers-reduced-motion: no-preference",
    );
  });

  test("leaves nothing of its own work in either directory, or beside them", () => {
    expect(readdirSync(join(into, Build.webDirectory)).sort()).toEqual([
      "assets",
      "favicon.ico",
    ]);
    expect(readdirSync(join(into, Build.adminDirectory))).toEqual(["assets"]);
    expect(readdirSync(into).sort()).toEqual(
      [Build.webDirectory, Build.adminDirectory].sort(),
    );
  });

  test("writes the mark as an icon file at the web Worker's root", () => {
    const icon = readFileSync(join(into, Build.webDirectory, "favicon.ico"));
    const view = new DataView(icon.buffer, icon.byteOffset, icon.byteLength);

    expect(readdirSync(join(into, Build.webDirectory)).sort()).toEqual([
      "assets",
      "favicon.ico",
    ]);
    const sizes = [16, 32, 48];
    // An icon (type 1), with a PNG at each size it carries.
    expect(view.getUint16(0, true)).toBe(0);
    expect(view.getUint16(2, true)).toBe(1);
    expect(view.getUint16(4, true)).toBe(sizes.length);
    sizes.forEach((size, index) => {
      const entry = 6 + 16 * index;
      const offset = view.getUint32(entry + 12, true);
      expect(view.getUint8(entry)).toBe(size);
      expect(Array.from(icon.subarray(offset, offset + 8))).toEqual([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ]);
      // The PNG's own header says the same size.
      expect(view.getUint32(offset + 16)).toBe(size);
    });
  });

  test("both origins serve Orbit and the public preview is a 2:1 PNG", () => {
    for (const directory of [web, admin]) {
      expect(read(directory, "orbit.svg")).toContain(
        'circle cx="32" cy="36" r="7.5"',
      );
      const touch = readFileSync(join(directory, "apple-touch-icon.png"));
      expect([touch.readUInt32BE(16), touch.readUInt32BE(20)]).toEqual([
        180, 180,
      ]);
    }
    const card = readFileSync(join(web, "social.png"));
    expect([card.readUInt32BE(16), card.readUInt32BE(20)]).toEqual([1280, 640]);
  });

  test("writes the control plane's files for the admin Worker, apart", () => {
    expect(readdirSync(admin).sort()).toEqual([
      "admin.css",
      "admin.js",
      "admin.js.map",
      "apple-touch-icon.png",
      "orbit.svg",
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

  test("a first visit shows no analytics prompt and sends no browser events", () => {
    const site = read(
      join(withAnalytics, Build.webDirectory, "assets"),
      "siteAnalytics.js",
    );
    const prompts: unknown[] = [];
    const events: unknown[] = [];
    runInNewContext(site, {
      location: { pathname: "/" },
      navigator: { locks: {} },
      localStorage: { getItem: () => null },
      document: {
        getElementById: () => null,
        createElement: () => ({ setAttribute() {}, append() {} }),
        body: { append: (element: unknown) => prompts.push(element) },
      },
      fetch: (url: string) => {
        events.push(url);
        return Promise.resolve();
      },
    });
    expect(prompts).toEqual([]);
    expect(events).toEqual([]);
  });

  test("only a refusal reaches cookies and only a grant starts browser capture", () => {
    const site = read(
      join(withAnalytics, Build.webDirectory, "assets"),
      "siteAnalytics.js",
    );
    const visit = (choice: string | null) => {
      const events: unknown[] = [];
      const document = {
        cookie: "",
        getElementById: () => null,
        addEventListener() {},
        referrer: "",
      };
      runInNewContext(site, {
        URL,
        URLSearchParams,
        document,
        location: { pathname: "/", search: "" },
        navigator: { locks: {} },
        localStorage: {
          getItem: (name: string) =>
            name === "durablehooks.analytics.v2" ? choice : null,
        },
        fetch: (_url: string, init: { body: string }) => {
          events.push(JSON.parse(init.body));
          return Promise.resolve();
        },
      });
      return { cookie: document.cookie, events };
    };
    expect(visit(null)).toEqual({ cookie: "", events: [] });
    expect(visit("off")).toEqual({
      cookie: "dh-no-count=1; Path=/; Max-Age=31536000; SameSite=Lax; Secure",
      events: [],
    });
    const allowed = visit("approved-browser");
    expect(allowed.cookie).toBe("");
    expect(allowed.events).toMatchObject([
      {
        event: "site page viewed",
        properties: { distinct_id: "approved-browser" },
      },
    ]);
  });

  test("a blocked preference cookie reports a partial opt-out", async () => {
    const site = read(
      join(withAnalytics, Build.webDirectory, "assets"),
      "siteAnalytics.js",
    );
    const stored = new Map<string, string>();
    const elements: Array<{ textContent: string; onclick?: () => void }> = [];
    const document = {
      get cookie() {
        return "";
      },
      set cookie(_value: string) {},
      getElementById: (name: string) =>
        name === "analytics-choice" ? { append() {} } : null,
      createElement: () => {
        const element = { textContent: "", setAttribute() {}, append() {} };
        elements.push(element);
        return element;
      },
    };
    runInNewContext(site, {
      document,
      location: { pathname: "/privacy" },
      navigator: {
        locks: { request: (_name: string, task: () => string) => task() },
      },
      localStorage: {
        getItem: (name: string) => stored.get(name) ?? null,
        setItem: (name: string, value: string) => stored.set(name, value),
        removeItem: (name: string) => stored.delete(name),
      },
    });
    const optOut = elements.find((e) => e.textContent === "Opt out");
    expect(optOut).toBeDefined();
    optOut?.onclick?.();
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    expect(stored.get("durablehooks.analytics.v1")).toBe("off");
    expect(
      elements.some((e) =>
        e.textContent.includes("couldn’t save your opt-out cookie"),
      ),
    ).toBe(true);
  });

  test("with a token, only the dashboard uses the SDK and the site offers consent", () => {
    const script = read(
      join(withAnalytics, Build.webDirectory, "assets"),
      "main.js",
    );
    expect(script).toContain(token);
    expect(script).toContain("posthog");

    const site = read(
      join(withAnalytics, Build.webDirectory, "assets"),
      "siteAnalytics.js",
    );
    expect(site).toContain(token);
    expect(site).toContain("Allow analytics");
    expect(site).toContain("site page viewed");
    expect(site).not.toContain("posthog-js");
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
