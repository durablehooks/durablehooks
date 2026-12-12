/**
 * The dashboard's one document, and which paths this origin hands to the
 * API Worker instead of answering itself.
 */
import { describe, expect, it } from "bun:test";
import { Effect } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as Head from "../../src/Head.ts";
import * as AppShell from "../../src/worker/AppShell.ts";
import { isForwarded, isUpgrade } from "../../src/worker/Forwarded.ts";
import * as Site from "../../src/worker/Site.ts";

const render = (response: Effect.Effect<Response>) =>
  Effect.runPromise(
    AppShell.render.pipe(
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.make((request) => {
          expect(request.url).toBe("https://api.test/v1/sign-in");
          expect(request.headers.cookie).toBeUndefined();
          expect(request.headers.authorization).toBeUndefined();
          return Effect.map(response, (value) =>
            HttpClientResponse.fromWeb(request, value),
          );
        }).pipe(
          HttpClient.mapRequest(
            HttpClientRequest.prependUrl("https://api.test"),
          ),
        ),
      ),
    ),
  );

const html = await render(
  Effect.sync(() => Response.json({ mail: true, passkeys: false })),
);

describe("the dashboard's document", () => {
  const shell = AppShell.make({ html });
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
      expect(reply?.body).toContain('aria-busy="true"');
      expect(reply?.body).toContain(
        'type="application/json" id="dashboard-state"',
      );
      expect(reply?.body).toContain('"mail":true');
      expect(reply?.body).toContain('"passkeys":false');
      expect(reply?.body).toContain(
        '<script type="module" src="/assets/main.js"></script>',
      );
    });
  }

  it("keeps the opening screen and leaves failed reads to the browser", async () => {
    const body = await render(
      Effect.sync(() => new Response("upstream detail", { status: 503 })),
    );
    expect(body).toContain('aria-busy="true"');
    expect(body).not.toContain("upstream detail");
    expect(body).not.toContain("GetSignInMethods");
  });

  it("serves the opening screen even if the API never responds", async () => {
    const body = await render(Effect.never);
    expect(body).toContain('aria-busy="true"');
    expect(body).not.toContain("GetSignInMethods");
  });

  it("can mount in the browser after a render defect and caches the next successful render", async () => {
    let renders = 0;
    const dashboard = await Effect.runPromise(
      AppShell.cached(
        Effect.sync(() => {
          if (++renders === 1) throw new Error("dashboard render failed");
          return shell;
        }),
        AppShell.make(),
      ),
    );
    const get = async () =>
      (await Effect.runPromise(dashboard)).respond({
        method: "GET",
        path: "/app",
      });
    const first = await get();
    expect(first?.status).toBe(200);
    expect(first?.body).toContain('<div id="app"></div>');
    expect(first?.body).toContain(
      '<script type="module" src="/assets/main.js"></script>',
    );
    expect(first?.body).not.toContain("dashboard-state");
    expect((await get())?.body).toBe(html);
    expect((await get())?.body).toBe(html);
    expect(renders).toBe(2);
  });

  it("loads the stylesheet the public site loads, and Geist", () => {
    const body = open("/app")?.body ?? "";

    expect(body).toContain(Head.tags);
    expect(body).toContain('<link rel="stylesheet" href="/assets/main.css" />');
    expect(body).toContain(
      '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?',
    );
    expect(body).toContain('<link rel="icon" href="/assets/orbit.svg"');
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
    expect(body.match(/<script type="module"/g)).toHaveLength(1);
    expect(body.match(/<script/g)).toHaveLength(2);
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
