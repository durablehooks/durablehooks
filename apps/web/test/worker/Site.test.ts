/**
 * What the site answers to a request: which page, with which status and
 * headers, and when it sends no body at all. What the pages show is in
 * `test/site/Pages.test.ts`.
 */
import { describe, expect, it } from "bun:test";
import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";
import * as Links from "../../src/site/Links.ts";
import * as Render from "../../src/site/Render.ts";
import * as Site from "../../src/worker/Site.ts";
import { toResponse } from "../../src/worker/WebWorker.ts";

const site = await Effect.runPromise(Site.render(Links.defaults));

const get = (path: string, ifNoneMatch?: string) =>
  site.respond({ method: "GET", path, ifNoneMatch });

/** The body of a reply that must have one. */
const bodyOf = (reply: Site.Reply): string => {
  expect(reply.body).not.toBeNull();
  return reply.body ?? "";
};

const pages = ["/", "/pricing", "/docs", "/docs/routing", "/docs/cli"] as const;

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
        path.startsWith("/docs")
          ? Site.docsContentSecurityPolicy
          : Site.contentSecurityPolicy,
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
  }

  it("each address has its own page", () => {
    expect(bodyOf(get("/"))).toContain("Works with every provider");
    expect(bodyOf(get("/pricing"))).toContain("Start free, scale as you grow");
    expect(get("/").headers.etag).not.toBe(get("/pricing").headers.etag);
  });

  it("is the same page every time it is asked for", () => {
    expect(get("/").body).toBe(get("/").body);
    expect(get("/").headers.etag).toBe(get("/").headers.etag);
  });

  it("serves whatever it was given, rendered", () => {
    const other = Site.make({
      pages: new Map([["/about", "<p>About</p>"]]),
      texts: new Map(),
      scripted: new Set(),
      notFound: "<p>Nothing</p>",
    });

    expect(other.respond({ method: "GET", path: "/about" }).body).toBe(
      "<p>About</p>",
    );
    expect(other.respond({ method: "GET", path: "/" }).status).toBe(404);
    expect(other.respond({ method: "GET", path: "/" }).body).toBe(
      "<p>Nothing</p>",
    );
  });

  it("is rendered with the links it is given", async () => {
    const rendered = await Effect.runPromise(
      Render.render(Links.make("https://example.com/fork")),
    );

    expect(rendered.pages.get("/")).toContain(
      'href="https://example.com/fork#readme"',
    );
    expect(rendered.pages.get("/")).not.toContain(Links.repository);
  });
});

describe("the docs", () => {
  it("are pages of the site, each at its address", () => {
    expect(bodyOf(get("/docs"))).toContain("Three ways in");
    expect(bodyOf(get("/docs/cli"))).toContain("dh login");
    expect(get("/docs").headers.etag).not.toBe(get("/docs/cli").headers.etag);
  });

  it("redirect a trailing slash, as every page does", () => {
    for (const path of ["/docs/", "/docs/cli/"]) {
      const reply = get(path);
      expect(reply.status).toBe(308);
      expect(reply.headers.location).toBe(path.slice(0, -1));
    }
  });

  it("answer an address they do not have with the site's 404 page", () => {
    for (const path of ["/docs/nope", "/docs/cli/more", "/docs/index"]) {
      const reply = get(path);
      expect(reply.status).toBe(404);
      expect(bodyOf(reply)).toContain("Page not found");
    }
  });

  it("serve llms.txt as text, with the pages' headers", () => {
    const reply = get("/docs/llms.txt");

    expect(reply.status).toBe(200);
    expect(reply.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(reply.headers["content-security-policy"]).toBe(
      Site.contentSecurityPolicy,
    );
    expect(reply.headers["x-content-type-options"]).toBe("nosniff");
    expect(bodyOf(reply).startsWith("# Durablehooks docs\n")).toBe(true);
    expect(get("/docs/llms.txt", reply.headers.etag).status).toBe(304);
    expect(
      site.respond({ method: "HEAD", path: "/docs/llms.txt" }).body,
    ).toBeNull();
  });
});

describe("the policy the docs are sent with", () => {
  const policy = Site.docsContentSecurityPolicy;

  it("is the site's, with scripts and fetches from this origin", () => {
    expect(policy).toBe(
      `${Site.contentSecurityPolicy.replace("script-src 'none'", "script-src 'self'")}; connect-src 'self'`,
    );
    expect(policy).not.toContain("unsafe-inline");
    expect(policy).not.toContain("unsafe-eval");
    expect(policy).toContain("default-src 'none'");
  });

  it("is sent with the docs pages only", () => {
    for (const path of ["/", "/pricing", "/nope", "/docs/nope"]) {
      expect(get(path).headers["content-security-policy"]).toBe(
        Site.contentSecurityPolicy,
      );
    }
    for (const path of ["/docs", "/docs/cli"]) {
      expect(get(path).headers["content-security-policy"]).toBe(policy);
      expect(
        get(path, get(path).headers.etag).headers["content-security-policy"],
      ).toBe(policy);
    }
    expect(get("/docs/llms.txt").headers["content-security-policy"]).toBe(
      Site.contentSecurityPolicy,
    );
  });
});

describe("the policy the pages are sent with", () => {
  const policy = Site.contentSecurityPolicy;

  it("lets a page run nothing and connect to nothing", () => {
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("script-src 'none'");
    expect(policy).not.toContain("connect-src");
    expect(policy).not.toContain("unsafe-inline");
    expect(policy).not.toContain("unsafe-eval");
  });

  it("allows exactly what a page loads: the stylesheet, Geist, and its own icon", () => {
    expect(policy).toContain("style-src 'self' https://fonts.googleapis.com");
    expect(policy).toContain("font-src https://fonts.gstatic.com");
    expect(policy).toContain("img-src 'self' data:");
    expect(policy).toContain("frame-ancestors 'none'");
  });
});

describe("HEAD", () => {
  for (const path of pages) {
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

describe("the built files", () => {
  // The stylesheet and the dashboard's script are static assets, served
  // before the Worker is asked. What reaches the site is a file that is
  // not there.
  for (const path of [
    "/assets/main.css",
    "/assets/nope.js",
    "/assets/site.0000000.css",
  ]) {
    it(`${path}, when it does not exist, is not answered with a page`, () => {
      const reply = get(path);

      expect(reply.status).toBe(404);
      expect(reply.body).toBeNull();
      expect(reply.headers["content-type"]).toBeUndefined();
      expect(reply.headers["cache-control"]).toBe("no-store");
      expect(reply.headers["x-content-type-options"]).toBe("nosniff");
    });
  }
});

describe("entity tags", () => {
  it("change when the page does, and only then", () => {
    expect(Site.contentHash("a")).toBe(Site.contentHash("a"));
    expect(Site.contentHash("a")).not.toBe(Site.contentHash("b"));
    expect(Site.contentHash("a")).toMatch(/^[0-9a-f]{1,14}$/);
  });

  it("a revalidation of an unchanged page is answered 304", () => {
    const etag = get("/").headers.etag ?? "";
    const reply = get("/", etag);

    expect(reply.status).toBe(304);
    expect(reply.body).toBeNull();
    expect(reply.headers.etag).toBe(etag);
    expect(reply.headers["cache-control"]).toBe(
      "public, max-age=0, must-revalidate",
    );
    expect(get("/", '"other"').status).toBe(200);
  });

  it("are matched as a browser sends them: weak, listed, or any", () => {
    const etag = get("/pricing").headers.etag ?? "";

    expect(get("/pricing", `W/${etag}`).status).toBe(304);
    expect(get("/pricing", `"other", ${etag}`).status).toBe(304);
    expect(get("/pricing", "*").status).toBe(304);
    expect(get("/pricing", get("/").headers.etag).status).toBe(200);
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
      expect(reply.headers.etag).toBeUndefined();
      expect(reply.headers["content-security-policy"]).toBe(
        Site.contentSecurityPolicy,
      );
      expect(body).toContain("Page not found");
      expect(body).toContain("Back to home");
    });
  }

  it("a trailing slash is redirected to the page", () => {
    const reply = get("/pricing/");

    expect(reply.status).toBe(308);
    expect(reply.headers.location).toBe("/pricing");
    expect(get("/nope/").status).toBe(404);
  });

  it("a method other than GET or HEAD is refused", () => {
    for (const path of ["/", "/nope"]) {
      const reply = site.respond({ method: "POST", path });

      expect(reply.status).toBe(405);
      expect(reply.headers.allow).toBe("GET, HEAD");
      expect(reply.headers["cache-control"]).toBe("no-store");
      expect(reply.body).toBeNull();
    }
  });
});
