/**
 * The dashboard's one document, and which paths this origin hands to the
 * API Worker instead of answering itself.
 */
import { describe, expect, it } from "bun:test";
import * as Head from "../../src/Head.ts";
import * as AppShell from "../../src/worker/AppShell.ts";
import { isForwarded, isUpgrade } from "../../src/worker/Forwarded.ts";
import * as Site from "../../src/worker/Site.ts";

describe("the dashboard's document", () => {
  const shell = AppShell.make();
  const open = (path: string, method = "GET") =>
    shell.respond({ method, path });

  for (const path of ["/app", "/app/", "/app/env/env_1/requests", "/app/x"]) {
    it(`${path} is the app's one document`, () => {
      const reply = open(path);

      expect(reply?.status).toBe(200);
      expect(reply?.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(reply?.headers["cache-control"]).toBe("no-store");
      expect(reply?.headers["x-frame-options"]).toBe("DENY");
      expect(reply?.headers["content-security-policy"]).toBe(
        AppShell.contentSecurityPolicy,
      );
      expect(reply?.body?.startsWith("<!doctype html>")).toBe(true);
      expect(reply?.body).toContain('<div id="app"></div>');
      expect(reply?.body).toContain(
        '<script type="module" src="/assets/main.js"></script>',
      );
    });
  }

  it("loads the stylesheet the public site loads, and Geist", () => {
    const body = open("/app")?.body ?? "";

    expect(body).toContain(Head.tags);
    expect(body).toContain('<link rel="stylesheet" href="/assets/main.css" />');
    expect(body).toContain(
      '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?',
    );
    expect(body).toContain('<link rel="icon" href="data:image/svg+xml,');
  });

  it("lets the page run and connect to nothing but this origin", () => {
    expect(AppShell.contentSecurityPolicy).toContain("script-src 'self'");
    expect(AppShell.contentSecurityPolicy).toContain("connect-src 'self'");
    expect(AppShell.contentSecurityPolicy).not.toContain("script-src-attr");
    expect(AppShell.contentSecurityPolicy).toContain("default-src 'none'");
    // Never framed by another site, and a form posts nowhere else.
    expect(AppShell.contentSecurityPolicy).toContain("frame-ancestors 'none'");
    expect(AppShell.contentSecurityPolicy).toContain("form-action 'self'");
  });

  it("with the devtools, adds their frame's stylesheet and their server, and nothing else", () => {
    const reply = AppShell.make({
      devtools: true,
    }).respond({ method: "GET", path: "/app" });
    const policy = reply?.headers["content-security-policy"] ?? "";

    expect(policy).toBe(AppShell.devToolsContentSecurityPolicy);
    expect(policy).toContain(
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    );
    expect(policy).toContain(
      "connect-src 'self' http://127.0.0.1:4774 ws://127.0.0.1:4774",
    );
    // What the page may run and where it may be framed are unchanged.
    expect(policy).toContain("script-src 'self'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(
      policy
        .split("; ")
        .filter(
          (directive) =>
            !AppShell.contentSecurityPolicy.split("; ").includes(directive),
        ),
    ).toHaveLength(2);
    // Off unless asked for.
    expect(open("/app")?.headers["content-security-policy"]).not.toContain(
      "127.0.0.1",
    );
  });

  it("is the only document that may run its own script, beside the docs' one", () => {
    expect(Site.contentSecurityPolicy).toContain("script-src 'none'");
    expect(Site.contentSecurityPolicy).not.toContain("style-src-attr");
    // The one exception: a docs page runs the docs kit's script, from this
    // origin, and nothing inline.
    expect(Site.docsContentSecurityPolicy).toContain("script-src 'self'");
    expect(Site.docsContentSecurityPolicy).not.toContain("unsafe-inline");
    expect(Site.docsContentSecurityPolicy).not.toContain("style-src-attr");
  });

  it("names no address of its own: the dashboard asks the API", () => {
    const body = open("/app")?.body ?? "";

    expect(body).not.toContain('<meta name="durablehooks-');
    expect(body.match(/<script/g)).toHaveLength(1);
  });

  it("answers only to reading", () => {
    expect(open("/app", "POST")?.status).toBe(405);
    expect(open("/app", "HEAD")?.status).toBe(200);
    expect(open("/app", "HEAD")?.body).toBeNull();
  });

  it("leaves every other path to the site, the built files among them", () => {
    for (const path of [
      "/",
      "/pricing",
      "/apple",
      "/v1/whoami",
      "/assets/main.js",
      "/assets/main.css",
    ]) {
      expect(open(path)).toBeNull();
    }
  });
});

describe("what a document's head is written with", () => {
  it("makes text safe between tags and inside quotes", () => {
    expect(Head.escape(`<a href="x">Tom & 'Jerry'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;",
    );
  });
});

describe("the paths passed on to the API", () => {
  it("are the management API and sign-in, and nothing else", () => {
    expect(isForwarded("/v1/whoami")).toBe(true);
    expect(isForwarded("/api/auth/sign-in/email")).toBe(true);
    expect(isForwarded("/v1")).toBe(false);
    expect(isForwarded("/api/other")).toBe(false);
    expect(isForwarded("/device")).toBe(false);
    expect(isForwarded("/app/v1/whoami")).toBe(false);
    expect(isForwarded("/assets/main.css")).toBe(false);
  });

  it("tell a WebSocket upgrade apart by its header, to pass it on whole", () => {
    expect(isUpgrade({ upgrade: "websocket" })).toBe(true);
    expect(isUpgrade({ upgrade: "WebSocket" })).toBe(true);
    expect(isUpgrade({ upgrade: "h2c" })).toBe(false);
    expect(isUpgrade({})).toBe(false);
  });
});
