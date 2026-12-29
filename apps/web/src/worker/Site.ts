/**
 * What the site answers to each request, as a pure function of the method,
 * the origin, path and `If-None-Match` header. The pages are the public site's
 * and the docs', and `llms.txt` is served beside the docs as plain text,
 * each docs page's Markdown at its address with `.md` added as Markdown
 * (naming its HTML page as canonical in a `Link` header, where the origin
 * is known),
 * `robots.txt` as text and `sitemap.xml` as XML, with the same headers and
 * cached as the pages are. The web Worker turns the answer
 * into a response; the tests call it directly.
 *
 * The pages are documents rendered once (`site/Render.ts`), never per
 * request: `make` takes them rendered, and `render` does both steps.
 *
 * The site is not all this origin serves. The stylesheet and the
 * dashboard's script are static files under `/assets/`, and the icon
 * crawlers ask for is `/favicon.ico` (`Favicon.ts`), served before the
 * Worker runs, and the Worker answers `/app` (the dashboard), `/v1` and
 * `/api/auth` (passed on to the API Worker) before it asks here. Asked for
 * one of those, or for anything else it has no page for, the site answers
 * with its 404 page.
 */
import type * as DocsKit from "@durablehooks/docs-kit/Manifest";
import { Effect, type Option, References } from "effect";
import * as DocsManifest from "../site/DocsManifest.ts";
import type { Links } from "../site/Links.ts";
import * as IndexNow from "../site/IndexNow.ts";
import * as Render from "../site/Render.ts";
import * as Kept from "./Kept.ts";
import * as Security from "./Security.ts";

export interface Reply {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  /** `null` for `HEAD`, a 304, a 405 and a file that does not exist. */
  readonly body: string | null;
}

/**
 * The pages' policy: no script at all, the stylesheet from this origin,
 * and Geist from Google Fonts. No inline style, no framing, no plugins, and
 * nothing to connect to.
 */
export const contentSecurityPolicy = [
  "default-src 'none'",
  "script-src 'none'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data:",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** Copying prompts and generating test signatures need local scripts but no network connections. */
export const quickstartContentSecurityPolicy = contentSecurityPolicy.replace(
  "script-src 'none'",
  "script-src 'self'",
);
const quickstartSecurity = Security.forDocument(
  quickstartContentSecurityPolicy,
);

/**
 * A docs page's policy: the site's, and one script from this origin, which
 * may fetch the search index from this origin. Still no inline script, no
 * `eval` and no inline style.
 */
export const docsContentSecurityPolicy = quickstartContentSecurityPolicy.concat(
  "; connect-src 'self'",
);

const pageSecurity = Security.forDocument(contentSecurityPolicy);
const docsSecurity = Security.forDocument(docsContentSecurityPolicy);

/** Pages are revalidated on every visit, so a new deploy shows at once. */
const pageCache = "public, max-age=0, must-revalidate";

const html = "text/html; charset=utf-8";

const text = "text/plain; charset=utf-8";

const xml = "application/xml; charset=utf-8";

const markdown = "text/markdown; charset=utf-8";

/**
 * A 53-bit hash of a string (cyrb53, public domain), as 13 hex digits at
 * most: a page's entity tag. It only has to change when the page does, so
 * a fast non-cryptographic hash is enough, and it is the same in every
 * runtime: it uses only `Math.imul` on char codes.
 */
export const contentHash = (value: string): string => {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
};

interface Page {
  readonly body: string;
  readonly etag: string;
  readonly contentType: string;
  readonly security: Readonly<Record<string, string>>;
}

const page = (
  body: string,
  contentType: string = html,
  headers = pageSecurity,
): Page => ({
  body,
  etag: `"${contentHash(body)}"`,
  contentType,
  security: headers,
});

export interface Site {
  readonly respond: (request: {
    readonly method: string;
    readonly path: string;
    readonly origin?: string;
    readonly ifNoneMatch?: string | undefined;
  }) => Reply;
}

/** The site that serves these rendered pages. */
export const make = (rendered: Render.Rendered): Site => {
  const pages = new Map<string, Page>([
    ...Array.from(
      rendered.pages,
      ([path, body]) =>
        [
          path,
          page(
            body,
            html,
            rendered.scripted.has(path)
              ? docsSecurity
              : path === "/" ||
                  path === "/start" ||
                  path === "/tools" ||
                  path.startsWith("/tools/")
                ? quickstartSecurity
                : pageSecurity,
          ),
        ] as const,
    ),
    ...Array.from(
      rendered.texts,
      ([path, body]) => [path, page(body, text)] as const,
    ),
    ...Array.from(
      rendered.markdown,
      ([path, { body, canonical }]) =>
        [
          path,
          page(
            body,
            markdown,
            canonical === null
              ? pageSecurity
              : { ...pageSecurity, link: `<${canonical}>; rel="canonical"` },
          ),
        ] as const,
    ),
    ...Array.from(
      rendered.xml,
      ([path, body]) => [path, page(body, xml)] as const,
    ),
  ]);
  const notFound = page(rendered.notFound);

  return {
    respond: ({ method, path, origin, ifNoneMatch }) => {
      // A static file is served before the Worker is asked, so a path
      // under `/assets/` that reaches here names a file that does not
      // exist. It is not answered with a page: whatever asked for a
      // stylesheet or a script cannot use one.
      if (path.startsWith("/assets/")) {
        return {
          status: 404,
          headers: { ...Security.base, "cache-control": "no-store" },
          body: null,
        };
      }

      // Alternate hostnames can reach the same production Worker.
      const lookup = (name: string) =>
        name === IndexNow.path && origin !== IndexNow.origin
          ? undefined
          : pages.get(name);
      const found = lookup(path);

      if (method !== "GET" && method !== "HEAD") {
        return {
          status: 405,
          headers: {
            ...pageSecurity,
            allow: "GET, HEAD",
            "cache-control": "no-store",
          },
          body: null,
        };
      }
      const withBody = (status: number, served: Page, cache: string) => ({
        status,
        headers: {
          ...served.security,
          "content-type": served.contentType,
          "cache-control": cache,
          ...(status === 200 ? { etag: served.etag } : {}),
        },
        body: method === "HEAD" ? null : served.body,
      });

      if (found === undefined) {
        // `/pricing/` is `/pricing`.
        if (
          path.length > 1 &&
          path.endsWith("/") &&
          lookup(path.slice(0, -1)) !== undefined
        ) {
          return {
            status: 308,
            headers: { ...Security.base, location: path.slice(0, -1) },
            body: null,
          };
        }
        return withBody(404, notFound, "no-store");
      }
      if (ifNoneMatch !== undefined && matches(ifNoneMatch, found.etag)) {
        return {
          status: 304,
          headers: {
            ...found.security,
            etag: found.etag,
            "cache-control": pageCache,
          },
          body: null,
        };
      }
      return withBody(200, found, pageCache);
    },
  };
};

/**
 * The site with these links, on this origin when it is known: every page
 * rendered, then served.
 */
export const render = (
  links: Links,
  origin?: Option.Option<string>,
  settings?: Render.Settings,
  manifest?: DocsKit.Manifest,
): Effect.Effect<Site> =>
  Effect.map(Render.render(links, origin, manifest, settings), make);

/**
 * The site, rendered by the first request that needs a page and kept for
 * as long as the isolate lives.
 *
 * Requests that reach a new isolate together must not wait on each other's
 * render (`Kept.ts`), and should not each render every page. The docs
 * manifest is the one thing read from outside, so each request reads that
 * first, and the render then runs without giving up the thread: on workerd
 * the first request's is done before the next one looks, and is kept.
 */
export const kept = (
  links: Links,
  origin?: Option.Option<string>,
  settings?: Render.Settings,
): Effect.Effect<Effect.Effect<Site>> =>
  Effect.gen(function* () {
    const manifest = yield* Kept.make(DocsManifest.load);
    const site = yield* Kept.make(
      Effect.flatMap(manifest, (docs) => render(links, origin, settings, docs)),
    );
    // Around both: set on the render alone, workerd rendered once a request.
    return Effect.andThen(manifest, site).pipe(
      Effect.provideService(References.PreventSchedulerYield, true),
    );
  });

/** Whether an `If-None-Match` header names this entity tag. */
const matches = (header: string, etag: string): boolean =>
  header
    .split(",")
    .map((each) => each.trim().replace(/^W\//, ""))
    .some((each) => each === etag || each === "*");
