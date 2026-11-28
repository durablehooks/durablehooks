import { describe, expect, it } from "bun:test";
import { HttpServerResponse } from "effect/http";
import * as AppShell from "../src/AppShell.ts";
import * as Assets from "../src/Assets.ts";
import { brands, plans, providers } from "../src/Content.ts";
import { isForwarded } from "../src/Forwarded.ts";
import * as Links from "../src/Links.ts";
import * as Site from "../src/Site.ts";
import * as Sprite from "../src/Sprite.ts";
import { toResponse } from "../src/WebWorker.ts";

const site = Site.make(Links.defaults);

const get = (path: string, ifNoneMatch?: string) =>
  site.respond({ method: "GET", path, ifNoneMatch });

/** The body of a reply that must have one. */
const bodyOf = (reply: Site.Reply): string => {
  expect(reply.body).not.toBeNull();
  return reply.body ?? "";
};

const pages = ["/", "/pricing"] as const;

describe("pages", () => {
  for (const path of pages) {
    it(`${path} is an HTML page with the site's security headers`, () => {
      const reply = get(path);

      expect(reply.status).toBe(200);
      expect(reply.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(reply.headers["cache-control"]).toBe(
        "public, max-age=0, must-revalidate",
      );
      expect(reply.headers.etag).toMatch(/^"[0-9a-f]+"$/);
      expect(reply.headers["content-security-policy"]).toBe(
        Site.contentSecurityPolicy,
      );
      expect(reply.headers["x-frame-options"]).toBe("DENY");
      expect(reply.headers["x-content-type-options"]).toBe("nosniff");
      expect(reply.headers["referrer-policy"]).toBe(
        "strict-origin-when-cross-origin",
      );
      expect(reply.headers["strict-transport-security"]).toBeDefined();
      expect(bodyOf(reply).startsWith("<!doctype html>")).toBe(true);
      expect(bodyOf(reply).trimEnd().endsWith("</html>")).toBe(true);
    });

    it(`${path} has the signed-out header, a main landmark and the footer`, () => {
      const body = bodyOf(get(path));

      expect(body).toContain('<header class="site">');
      expect(body).toContain('<main id="main">');
      expect(body).toContain('<footer class="sitefoot">');
      expect(body).toContain('<nav aria-label="Site">');
      expect(body).toContain('href="/app/sign-in">Sign in</a>');
      expect(body).toContain('href="/app/sign-up">Get started</a>');
      expect(body).toContain(`href="${Links.repository}">GitHub</a>`);
      expect(body).toContain('href="/#receive">Receive</a>');
      expect(body).toContain('href="/#send">Send</a>');
    });

    it(`${path} runs no inline script or style`, () => {
      const body = bodyOf(get(path));

      expect(body).not.toContain("<style");
      expect(body).not.toContain("style=");
      expect(body).not.toMatch(/<script(?![^>]*\ssrc=)/);
      expect(body).not.toMatch(/\son[a-z]+=/);
    });

    it(`${path} loads only assets this site serves, and Geist`, () => {
      const body = bodyOf(get(path));
      const references = Array.from(
        body.matchAll(/(?:href|src)="([^"#]*)[^"]*"/g),
        (match) => match[1] ?? "",
      );
      const assets = references.filter((each) => each.startsWith("/assets/"));

      expect(assets).toContain(Assets.stylesheet.path);
      expect(assets).toContain(Assets.sprite.path);
      for (const asset of assets) {
        expect(Assets.byPath.has(asset)).toBe(true);
      }
      for (const reference of references) {
        const allowed =
          reference === "" || // a fragment, such as the skip link
          reference.startsWith("/") ||
          reference.startsWith(Links.repository) ||
          reference.startsWith("https://fonts.googleapis.com") ||
          reference.startsWith("https://fonts.gstatic.com");
        expect({ reference, allowed }).toEqual({ reference, allowed: true });
      }
      expect(body).not.toContain('href="#"');
    });

    it(`${path} draws every icon from a symbol the sprite has`, () => {
      const body = bodyOf(get(path));
      const uses = Array.from(
        body.matchAll(/<use [^>]*href="([^"]*)#([^"]+)"/g),
        (match) => ({ file: match[1], id: match[2] ?? "" }),
      );

      expect(uses.length).toBeGreaterThan(0);
      for (const use of uses) {
        expect(use.file).toBe(Assets.sprite.path);
        expect(Sprite.ids.has(use.id)).toBe(true);
      }
    });

    it(`${path} has none of the mockup's scaffolding`, () => {
      const body = bodyOf(get(path));

      for (const scaffolding of [
        "Mocked pages",
        "Site map",
        "Signed in",
        "Signed out",
        "data-go",
        "data-theme",
        "data-auth",
        "data-screen",
        'class="window"',
        'class="index"',
        "avatar",
        "Open dashboard",
        ">Dashboard<",
        "Create your account",
        "Continue with",
        "<form",
        "<input",
        "<button",
        "standalone",
      ]) {
        expect({ scaffolding, found: body.includes(scaffolding) }).toEqual({
          scaffolding,
          found: false,
        });
      }
    });
  }

  it("the home page has the mockup's sections, in order", () => {
    const body = bodyOf(get("/"));
    const headings = [
      '<span class="gin">Receive</span> and <span class="gout">send</span> webhooks, reliably',
      "Works with every provider",
      "Receive webhooks from any provider",
      "Send webhooks to your customers",
      "Deliver to",
      "A portal for your customers",
      "Reliability you don&#39;t have to build",
      "Inspect every request",
      "Tools for the way you work",
      "Ready for real traffic",
      "Get your first webhook through in minutes",
    ];
    const positions = headings.map((heading) => body.indexOf(heading));

    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(body.match(/<h1[ >]/g)).toHaveLength(1);
  });

  it("the home page links its sections from the header", () => {
    const body = bodyOf(get("/"));

    expect(body).toContain('id="receive"');
    expect(body).toContain('id="send"');
  });

  it("the home page shows every provider, and the diagram with its pulses", () => {
    const body = bodyOf(get("/"));

    for (const key of providers) {
      expect(body).toContain(`>${brands[key].name}</span>`);
    }
    expect(body).toContain('<svg class="dia" viewBox="0 0 860 290" role="img"');
    expect(body.match(/class="flow /g)).toHaveLength(8);
    expect(body.match(/class="wire /g)).toHaveLength(8);
  });

  it("the home page is served with the live feed already filled", () => {
    const body = bodyOf(get("/"));
    const live =
      /<div class="ui" id="live"[^>]*>(.*?)<\/div><\/div>\s*<\/div>/s.exec(
        body,
      );

    expect(body).toContain(`<script src="${Assets.liveFeed.path}" defer>`);
    expect(live?.[0].match(/class="line"/g)).toHaveLength(4);
  });

  it("the pricing page has every plan and marks itself in the header", () => {
    const body = bodyOf(get("/pricing"));

    expect(body).toContain("<h1>Start free, scale as you grow</h1>");
    for (const plan of plans) {
      expect(body).toContain(`<h2>${plan.name}`);
      for (const feature of plan.features) {
        expect(body).toContain(feature);
      }
    }
    expect(body).toContain('href="/pricing" aria-current="page">Pricing</a>');
    expect(body).not.toContain(Assets.liveFeed.path);
  });
});

describe("HEAD", () => {
  for (const path of [...pages, Assets.stylesheet.path]) {
    it(`${path} answers with the GET headers and no body`, () => {
      const head = site.respond({ method: "HEAD", path });
      const full = get(path);

      expect(head.status).toBe(200);
      expect(head.body).toBeNull();
      expect(head.headers).toEqual(full.headers);
    });
  }

  it("is sent without a body", async () => {
    const response = HttpServerResponse.toWeb(
      toResponse(site.respond({ method: "HEAD", path: "/" })),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "text/html; charset=utf-8",
    );
    expect(await response.text()).toBe("");
  });
});

describe("assets", () => {
  for (const asset of Assets.byPath.values()) {
    it(`${asset.path} is cached for a year under a content-hashed name`, () => {
      const reply = get(asset.path);

      expect(asset.path).toMatch(/^\/assets\/[a-z]+\.[0-9a-f]+\.(css|js|svg)$/);
      expect(reply.status).toBe(200);
      expect(reply.headers["content-type"]).toBe(asset.contentType);
      expect(reply.headers["cache-control"]).toBe(
        "public, max-age=31536000, immutable",
      );
      expect(reply.headers["x-content-type-options"]).toBe("nosniff");
      expect(reply.headers["content-security-policy"]).toContain(
        "default-src 'none'",
      );
      expect(reply.body).toBe(asset.body);
    });
  }

  it("an asset under another hash is not found", () => {
    expect(get("/assets/site.0000000.css").status).toBe(404);
  });

  it("the name changes when the content does", () => {
    expect(Assets.contentHash("a")).toBe(Assets.contentHash("a"));
    expect(Assets.contentHash("a")).not.toBe(Assets.contentHash("b"));
  });

  it("the stylesheet follows the system theme and the viewport", () => {
    const css = Assets.stylesheet.body;

    expect(css).toContain("@media (prefers-color-scheme: dark)");
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).toContain("@media (max-width: 560px)");
    expect(css).not.toContain("data-theme");
    expect(css).not.toContain("@container");
    expect(css).not.toContain("cqi");
    expect(css).not.toContain(".window");
  });

  it("the stylesheet's blocks are balanced", () => {
    const css = Assets.stylesheet.body;
    let depth = 0;
    let lowest = 0;
    for (const character of css) {
      depth += character === "{" ? 1 : character === "}" ? -1 : 0;
      lowest = Math.min(lowest, depth);
    }
    expect({ depth, lowest }).toEqual({ depth: 0, lowest: 0 });
  });

  it("the stylesheet colours every brand that has a colour", () => {
    for (const [key, brand] of Object.entries(brands)) {
      if (brand.colour !== undefined) {
        expect(Assets.stylesheet.body).toContain(
          `.c-${key} { color: ${brand.colour} !important; }`,
        );
      }
    }
  });

  it("the script writes no HTML and respects reduced motion", () => {
    const script = Assets.liveFeed.body;

    expect(script).not.toContain("innerHTML");
    expect(script).toContain("prefers-reduced-motion: reduce");
  });

  it("the sprite is a standalone SVG document", () => {
    expect(
      Assets.sprite.body.startsWith('<svg xmlns="http://www.w3.org/2000/svg">'),
    ).toBe(true);
    expect(Sprite.ids.has("i-hook")).toBe(true);
  });
});

describe("other requests", () => {
  for (const path of [
    "/nope",
    "/app",
    "/api",
    "/sign-in",
    "/sign-up",
    "/device",
    "/portal/abc",
    "/favicon.ico",
  ]) {
    it(`${path} is the 404 page`, () => {
      const reply = get(path);
      const body = bodyOf(reply);

      expect(reply.status).toBe(404);
      expect(reply.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(reply.headers["cache-control"]).toBe("no-store");
      expect(reply.headers["content-security-policy"]).toBe(
        Site.contentSecurityPolicy,
      );
      expect(body).toContain("<h1>Page not found</h1>");
      expect(body).toContain('<header class="site">');
      expect(body).toContain('href="/">Back to home</a>');
    });
  }

  it("a revalidation of an unchanged page is answered 304", () => {
    const etag = get("/").headers.etag ?? "";
    const reply = get("/", etag);

    expect(reply.status).toBe(304);
    expect(reply.body).toBeNull();
    expect(reply.headers.etag).toBe(etag);
    expect(get("/", '"other"').status).toBe(200);
  });

  it("a trailing slash is redirected to the page", () => {
    const reply = get("/pricing/");

    expect(reply.status).toBe(308);
    expect(reply.headers.location).toBe("/pricing");
  });

  it("a method other than GET or HEAD is refused", () => {
    const reply = site.respond({ method: "POST", path: "/" });

    expect(reply.status).toBe(405);
    expect(reply.headers.allow).toBe("GET, HEAD");
    expect(reply.body).toBeNull();
  });
});

describe("the dashboard's document", () => {
  const shell = AppShell.make({ ingestOrigin: "https://in.example.com" });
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
      expect(reply?.body).toContain('<div id="app"></div>');
      expect(reply?.body).toContain(
        '<script type="module" src="/app/assets/main.js"></script>',
      );
    });
  }

  it("lets the page run and connect to nothing but this origin", () => {
    expect(AppShell.contentSecurityPolicy).toContain("script-src 'self'");
    expect(AppShell.contentSecurityPolicy).toContain("connect-src 'self'");
    expect(AppShell.contentSecurityPolicy).not.toContain("script-src-attr");
    expect(AppShell.contentSecurityPolicy).toContain("default-src 'none'");
  });

  it("says where webhooks are sent, when that is known", () => {
    expect(open("/app")?.body).toContain(
      '<meta name="durablehooks-ingest" content="https://in.example.com" />',
    );
    expect(
      AppShell.make({ ingestOrigin: null }).respond({
        method: "GET",
        path: "/app",
      })?.body,
    ).toContain('<meta name="durablehooks-ingest" content="" />');
  });

  it("a file the app does not have is not the document", () => {
    expect(open("/app/assets/nope.js")?.status).toBe(404);
    expect(open("/app/assets/nope.js")?.body).toBeNull();
  });

  it("answers only to reading", () => {
    expect(open("/app", "POST")?.status).toBe(405);
    expect(open("/app", "HEAD")?.status).toBe(200);
    expect(open("/app", "HEAD")?.body).toBeNull();
  });

  it("leaves every other path to the site", () => {
    for (const path of ["/", "/pricing", "/apple", "/v1/whoami"]) {
      expect(open(path)).toBeNull();
    }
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
  });
});
