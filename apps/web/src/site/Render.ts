/**
 * The site's pages as finished HTML documents: which page is at which
 * address, each rendered once with Effect UI's server renderer and set in
 * a document. The docs are pages like the others, one for each page of the
 * compiled manifest, and `llms.txt` beside them is their table of contents
 * as text. For crawlers, `robots.txt` keeps them out of the dashboard, and
 * `sitemap.xml` lists every page, each by its whole address on the site's
 * origin.
 *
 * The pages are static: what they show does not depend on who asks or
 * when. So the render keeps none of what a page that comes alive in the
 * browser would need. There is no script, no saved state and nothing to
 * hydrate, and a browser is sent only markup.
 *
 * This module is the one place that knows how a page becomes a document.
 * The web Worker calls it the first time a page is asked for and keeps the
 * result; a build could call it instead and write the documents to files,
 * and neither the pages nor what serves them would change.
 */
import type * as DocsKit from "@durablehooks/docs-kit/Manifest";
import { llmsTxt } from "@durablehooks/docs-kit/LlmsTxt";
import { HtmlServer } from "@effect/ui/html";
import { Effect, Option } from "effect";
import * as Head from "../Head.ts";
import { llmsTxtPath } from "./Docs.ts";
import * as DocsManifest from "./DocsManifest.ts";
import type { Links } from "./Links.ts";
import { makeDocsPage } from "./pages/DocsPage.ts";
import { HomePage } from "./pages/HomePage.ts";
import { NotFoundPage } from "./pages/NotFoundPage.ts";
import { PricingPage } from "./pages/PricingPage.ts";

/** The site, rendered: a document for each address, and one for every other. */
export interface Rendered {
  /** By path: `/`, `/pricing`, `/docs`, `/docs/cli`. */
  readonly pages: ReadonlyMap<string, string>;
  /** Plain text by path: `/docs/llms.txt`, `/robots.txt`. */
  readonly texts: ReadonlyMap<string, string>;
  /** XML by path: `/sitemap.xml`, when the site's origin is known. */
  readonly xml: ReadonlyMap<string, string>;
  /**
   * The pages that load a script, the docs' (`Head.docsScript`), and are
   * served with the policy that allows it. Every other page runs nothing.
   */
  readonly scripted: ReadonlySet<string>;
  readonly notFound: string;
}

/**
 * A rendered page as a whole document. The page's own `head` gives the
 * title, the description and the language; `Head.ts` gives what every
 * document on this origin loads.
 */
const document = (
  page: HtmlServer.Rendered<unknown>,
  script = "",
): string => `<!doctype html>
<html ${page.htmlAttributes}>
  <head>
    ${Head.tags}
    ${page.head}${script === "" ? "" : `\n    ${script}`}
  </head>
  <body ${page.bodyAttributes}>
    ${page.html}
  </body>
</html>
`;

// Nothing to wait for: a page reads no query, so the render is done as
// soon as the view has run.
const options = { budget: 0, static: true } as const;

/**
 * A rendered page as a document. A page whose view failed renders as
 * nothing, and says so only in the log; served, that is a blank page with
 * a 200. It is our own page that is broken, so the render dies instead.
 */
const finished =
  (name: string, script = "") =>
  (rendered: HtmlServer.Rendered<unknown>): Effect.Effect<string> =>
    rendered.model === undefined
      ? Effect.die(new Error(`The site's ${name} page did not render.`))
      : Effect.succeed(document(rendered, script));

/** Where the sitemap is, on the site's origin. */
export const sitemapPath = "/sitemap.xml";

/** Where `robots.txt` is. */
export const robotsPath = "/robots.txt";

const escapeXml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

/** The sitemap: each of these paths, by its whole address on `origin`. */
export const sitemap = (origin: string, paths: ReadonlyArray<string>): string =>
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${paths.map((path) => `  <url><loc>${escapeXml(`${origin}${path}`)}</loc></url>\n`).join("")}</urlset>
`;

/**
 * `robots.txt`: crawlers are welcome everywhere but the dashboard, whose
 * every address is the same document for someone signed out. It names
 * the sitemap where the site's origin is known.
 */
export const robots = (origin: Option.Option<string>): string =>
  [
    "User-agent: *",
    "Disallow: /app/",
    ...Option.match(origin, {
      onNone: () => [],
      onSome: (site) => ["", `Sitemap: ${site}${sitemapPath}`],
    }),
    "",
  ].join("\n");

/**
 * Every page, rendered with these links. The docs are the manifest the
 * build compiled, unless a test gives its own.
 *
 * `origin` is the site's own address, as the stack binds it into the web
 * Worker, for the sitemap, whose addresses must be whole. Without it, as
 * while the stack is planned, there is no sitemap and `robots.txt` names
 * none.
 *
 * The docs pages are rendered with the rest, so the first request an
 * isolate serves pays for all of them: a few milliseconds a page.
 */
export const render = (
  links: Links,
  origin: Option.Option<string> = Option.none(),
  given?: DocsKit.Manifest,
): Effect.Effect<Rendered> =>
  Effect.gen(function* () {
    const manifest = given ?? (yield* DocsManifest.load);
    const home = yield* HtmlServer.renderToHtml(
      HomePage,
      { links },
      options,
    ).pipe(Effect.flatMap(finished("home")));
    const pricing = yield* HtmlServer.renderToHtml(
      PricingPage,
      { links },
      options,
    ).pipe(Effect.flatMap(finished("pricing")));
    const notFound = yield* HtmlServer.renderToHtml(
      NotFoundPage,
      { links },
      options,
    ).pipe(Effect.flatMap(finished("not-found")));
    const DocsPage = makeDocsPage(manifest);
    const docsPages: Array<readonly [string, string]> = [];
    for (const page of manifest.pages) {
      docsPages.push([
        page.path,
        yield* HtmlServer.renderToHtml(
          DocsPage,
          { links, path: page.path },
          options,
        ).pipe(
          Effect.flatMap(finished(`docs ${page.path}`, Head.docsScriptTag)),
        ),
      ]);
    }
    const pages = new Map([["/", home], ["/pricing", pricing], ...docsPages]);
    return {
      pages,
      texts: new Map([
        [llmsTxtPath, llmsTxt(manifest)],
        [robotsPath, robots(origin)],
      ]),
      xml: Option.match(origin, {
        onNone: () => new Map(),
        onSome: (site) =>
          new Map([[sitemapPath, sitemap(site, Array.from(pages.keys()))]]),
      }),
      scripted: new Set(docsPages.map(([path]) => path)),
      notFound,
    };
  });
