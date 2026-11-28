/**
 * What the site answers to each request, as a pure function of the method,
 * the path and the `If-None-Match` header. The web Worker turns the answer
 * into a response; the tests call it directly.
 *
 * Every page and asset is built once, when `make` is called (at module
 * load in the Worker), never per request.
 *
 * The site is not all this origin serves: the web Worker answers `/app`
 * (the dashboard), `/v1` and `/api/auth` (passed on to the API Worker)
 * before it asks here. Asked for one of those, or for anything else it has
 * no page for, the site answers with its 404 page.
 */
import * as Assets from "./Assets.ts";
import * as HomePage from "./HomePage.ts";
import type { Links } from "./Links.ts";
import * as NotFoundPage from "./NotFoundPage.ts";
import * as PricingPage from "./PricingPage.ts";

export interface Reply {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  /** `null` for `HEAD`, a 304 and a 405. */
  readonly body: string | null;
}

/**
 * The pages' policy: scripts, styles and images from this origin only, plus
 * Geist from Google Fonts. No inline script or style, no framing, no
 * plugins, and nothing to connect to.
 */
export const contentSecurityPolicy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** Sent with every response. */
const security: Readonly<Record<string, string>> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "strict-transport-security": "max-age=31536000",
  "cross-origin-opener-policy": "same-origin",
  "permissions-policy":
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
};

/** Sent with every page. */
const pageSecurity: Readonly<Record<string, string>> = {
  ...security,
  "content-security-policy": contentSecurityPolicy,
  "x-frame-options": "DENY",
};

/** An asset is a file, never a document: it may run and load nothing. */
const assetSecurity: Readonly<Record<string, string>> = {
  ...security,
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
};

/** Pages are revalidated on every visit, so a new deploy shows at once. */
const pageCache = "public, max-age=0, must-revalidate";
/** Assets are named by their content, so a name never changes meaning. */
const assetCache = "public, max-age=31536000, immutable";

const html = "text/html; charset=utf-8";

interface Resource {
  readonly contentType: string;
  readonly body: string;
  readonly etag: string;
  readonly headers: Readonly<Record<string, string>>;
}

const resource = (
  contentType: string,
  body: string,
  headers: Readonly<Record<string, string>>,
): Resource => ({
  contentType,
  body,
  etag: `"${Assets.contentHash(body)}"`,
  headers,
});

export interface Site {
  readonly respond: (request: {
    readonly method: string;
    readonly path: string;
    readonly ifNoneMatch?: string | undefined;
  }) => Reply;
}

/** The site with these links, every page rendered now. */
export const make = (links: Links): Site => {
  const pages = new Map<string, Resource>([
    ["/", resource(html, HomePage.render(links), pageSecurity)],
    ["/pricing", resource(html, PricingPage.render(links), pageSecurity)],
  ]);
  const assets = new Map<string, Resource>(
    Array.from(Assets.byPath, ([path, asset]) => [
      path,
      resource(asset.contentType, asset.body, assetSecurity),
    ]),
  );
  const notFound = resource(html, NotFoundPage.render(links), pageSecurity);

  return {
    respond: ({ method, path, ifNoneMatch }) => {
      const page = pages.get(path);
      const asset = assets.get(path);
      const found = page ?? asset;
      const cache = asset ? assetCache : pageCache;

      if (method !== "GET" && method !== "HEAD") {
        return {
          status: 405,
          headers: {
            ...(found ?? notFound).headers,
            allow: "GET, HEAD",
            "cache-control": "no-store",
          },
          body: null,
        };
      }
      const withBody = (
        status: number,
        served: Resource,
        cacheControl: string,
      ) => ({
        status,
        headers: {
          ...served.headers,
          "content-type": served.contentType,
          "cache-control": cacheControl,
          ...(status === 200 ? { etag: served.etag } : {}),
        },
        body: method === "HEAD" ? null : served.body,
      });

      if (found === undefined) {
        // `/pricing/` is `/pricing`.
        if (
          path.length > 1 &&
          path.endsWith("/") &&
          pages.has(path.slice(0, -1))
        ) {
          return {
            status: 308,
            headers: { ...security, location: path.slice(0, -1) },
            body: null,
          };
        }
        return withBody(404, notFound, "no-store");
      }
      if (ifNoneMatch !== undefined && matches(ifNoneMatch, found.etag)) {
        return {
          status: 304,
          headers: {
            ...found.headers,
            etag: found.etag,
            "cache-control": cache,
          },
          body: null,
        };
      }
      return withBody(200, found, cache);
    },
  };
};

/** Whether an `If-None-Match` header names this entity tag. */
const matches = (header: string, etag: string): boolean =>
  header
    .split(",")
    .map((each) => each.trim().replace(/^W\//, ""))
    .some((each) => each === etag || each === "*");
