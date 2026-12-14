/**
 * The site's pages as finished HTML documents: which page is at which
 * address, each rendered once with Effect UI's server renderer and set in
 * a document. The docs are pages like the others, one for each page of the
 * compiled manifest, and `llms.txt` beside them is their table of contents
 * as text. For crawlers, `robots.txt` keeps them out of the dashboard, and
 * `sitemap.xml` lists every page, each by its whole address on the site's
 * origin.
 *
 * For agents and answer engines, each docs page is also served as
 * Markdown at its address with `.md` added, named in the page's head as
 * its alternate; the site's own `llms.txt` and `llms-full.txt` are at the
 * root (`LlmsTxt.ts`). For search engines and link previews, every page's
 * head says its canonical address and its Open Graph and Twitter card
 * tags, from the page's own title and description.
 *
 * The pages are static: what they show does not depend on who asks or
 * when. So the render keeps none of what a page that comes alive in the
 * browser would need. No hydration or saved state. The quickstart's
 * clipboard helper and the docs kit enhance server-rendered markup.
 *
 * This module is the one place that knows how a page becomes a document.
 * The web Worker calls it the first time a page is asked for and keeps the
 * result; a build could call it instead and write the documents to files,
 * and neither the pages nor what serves them would change.
 */
import type * as DocsKit from "@durablehooks/docs-kit/Manifest";
import { llmsTxt } from "@durablehooks/docs-kit/LlmsTxt";
import {
  markdownPath,
  pageMarkdown,
} from "@durablehooks/docs-kit/MarkdownPages";
import { HtmlServer } from "@effect/ui/html";
import { Effect, Option } from "effect";
import * as Head from "../Head.ts";
import { ToolsPage } from "./pages/ToolsPage.ts";
import { PolicyPage } from "./pages/PolicyPage.ts";
import {
  policies,
  toolPages,
  homeHead,
  pricingHead,
  startHead,
} from "./Content.ts";
import { llmsTxtPath } from "./Docs.ts";
import * as DocsManifest from "./DocsManifest.ts";
import type { Links } from "./Links.ts";
import * as IndexNow from "./IndexNow.ts";
import * as SiteLlms from "./LlmsTxt.ts";
import { docsHead, makeDocsPage } from "./pages/DocsPage.ts";
import { HomePage } from "./pages/HomePage.ts";
import { NotFoundPage } from "./pages/NotFoundPage.ts";
import { PricingPage } from "./pages/PricingPage.ts";
import { StartPage } from "./pages/StartPage.ts";

/**
 * What the deployment decides that the pages show, read where the web
 * Worker is built: `DURABLEHOOKS_BILLING` and `DURABLEHOOKS_SIGNUP_OPEN`,
 * each off with sign-in off.
 */
export interface Settings {
  readonly analytics?: boolean;
  readonly billing?: boolean;
  readonly signUpOpen?: boolean;
}

/** The site, rendered: a document for each address, and one for every other. */
export interface Rendered {
  /** By path: `/`, `/pricing`, `/docs`, `/docs/cli`. */
  readonly pages: ReadonlyMap<string, string>;
  /** Plain text by path: `/llms.txt`, `/docs/llms.txt`, `/robots.txt`. */
  readonly texts: ReadonlyMap<string, string>;
  /** Markdown by path: each docs page's, `/docs/cli.md`. */
  readonly markdown: ReadonlyMap<string, MarkdownPage>;
  /** XML by path: `/sitemap.xml`, when the site's origin is known. */
  readonly xml: ReadonlyMap<string, string>;
  /**
   * Docs pages need both their script and access to the search index.
   */
  readonly scripted: ReadonlySet<string>;
  readonly notFound: string;
}

/**
 * A docs page's Markdown, and the whole address of the HTML page it is an
 * alternate of, which its answer names as canonical so a search engine
 * indexes the page and not the text. `null` where the site's origin is not
 * known: an address is never guessed.
 */
export interface MarkdownPage {
  readonly body: string;
  readonly canonical: string | null;
}

/** What a page says of itself to a search engine and a link preview. */
export interface Meta {
  /** Its address on the site: `/`, `/docs/cli`. */
  readonly path: string;
  readonly title: string;
  readonly description: string;
  /** `article` for a docs page, `website` for the others. */
  readonly type: "website" | "article";
  /** Where its Markdown is, for a page that has one. */
  readonly markdown?: string | undefined;
}

/**
 * A page's canonical address, its Markdown alternate, and its Open Graph
 * and Twitter card tags. The canonical address and `og:url` are whole
 * addresses on the site's origin, so with no origin known they are left
 * out rather than guessed. The preview image also needs an absolute URL.
 */
export const metaTags = (meta: Meta, origin: Option.Option<string>): string =>
  [
    ...Option.match(origin, {
      onNone: () => [],
      onSome: (site) => [
        `<link rel="canonical" href="${Head.escape(`${site}${meta.path}`)}" />`,
      ],
    }),
    ...(meta.markdown === undefined
      ? []
      : [
          `<link rel="alternate" type="text/markdown" href="${Head.escape(meta.markdown)}" />`,
        ]),
    `<meta property="og:title" content="${Head.escape(meta.title)}" />`,
    `<meta property="og:description" content="${Head.escape(meta.description)}" />`,
    `<meta property="og:type" content="${meta.type}" />`,
    `<meta property="og:site_name" content="Durablehooks" />`,
    ...Option.match(origin, {
      onNone: () => [`<meta name="twitter:card" content="summary" />`],
      onSome: (site) => {
        const image = Head.escape(`${site}/assets/social.png`);
        return [
          `<meta property="og:url" content="${Head.escape(`${site}${meta.path}`)}" />`,
          `<meta property="og:image" content="${image}" />`,
          `<meta property="og:image:alt" content="Durablehooks" />`,
          `<meta name="twitter:card" content="summary_large_image" />`,
          `<meta name="twitter:image" content="${image}" />`,
          `<meta name="twitter:image:alt" content="Durablehooks" />`,
        ];
      },
    }),
  ].join("\n    ");

/**
 * A rendered page as a whole document. The page's own `head` gives the
 * title, the description and the language; `Head.ts` gives what every
 * document on this origin loads; `meta` what it says of itself to search
 * engines and link previews, where it is a page at an address.
 */
const document = (
  page: HtmlServer.Rendered<unknown>,
  script = "",
  meta = "",
): string => `<!doctype html>
<html ${page.htmlAttributes}>
  <head>
    ${Head.tags}
    ${page.head}${meta === "" ? "" : `\n    ${meta}`}${script === "" ? "" : `\n    ${script}`}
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
 * A rendered page as a document. A failed child can leave a page
 * incomplete even when the root rendered. Never serve that as a 200.
 */
export const finished =
  (name: string, script = "", meta = "") =>
  (rendered: HtmlServer.Rendered<unknown>): Effect.Effect<string> =>
    rendered.failures.length > 0 || rendered.model === undefined
      ? Effect.die(new Error(`The site's ${name} page did not render.`))
      : Effect.succeed(document(rendered, script, meta));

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
 * Worker, for the sitemap, whose addresses must be whole, and each page's
 * canonical address. Without it, as while the stack is planned, there is
 * no sitemap, `robots.txt` names none, and no page names its canonical
 * address; the `llms.txt` files link by path.
 *
 * `settings` are what the deployment decides that a page shows: whether
 * billing is on, for the pricing page, and whether anyone may sign up, for
 * the header's way in. Both are off unless given.
 *
 * The docs pages are rendered with the rest, so the first request an
 * isolate serves pays for all of them: a few milliseconds a page.
 */
export const render = (
  links: Links,
  origin: Option.Option<string> = Option.none(),
  given?: DocsKit.Manifest,
  settings: Settings = {},
): Effect.Effect<Rendered> =>
  Effect.gen(function* () {
    const manifest = given ?? (yield* DocsManifest.load);
    const site = Option.getOrElse(origin, () => "");
    const signUpOpen = settings.signUpOpen === true;
    const home = yield* HtmlServer.renderToHtml(
      HomePage,
      { links, signUpOpen },
      options,
    ).pipe(
      Effect.flatMap(
        finished(
          "home",
          Head.quickstartScriptTag,
          metaTags({ path: "/", type: "website", ...homeHead }, origin),
        ),
      ),
    );
    const start = yield* HtmlServer.renderToHtml(
      StartPage,
      { links, signUpOpen },
      options,
    ).pipe(
      Effect.flatMap(
        finished(
          "start",
          Head.quickstartScriptTag,
          metaTags({ path: "/start", type: "website", ...startHead }, origin),
        ),
      ),
    );
    const tools = yield* Effect.forEach(
      ["tester", "generator", "verifier"] as const,
      (tool) => {
        const page = toolPages[tool];
        return HtmlServer.renderToHtml(
          ToolsPage,
          { links, signUpOpen, tool },
          options,
        ).pipe(
          Effect.flatMap(
            finished(
              tool,
              tool === "tester"
                ? Head.quickstartScriptTag
                : '<script type="module" src="/assets/tools.js"></script>',
              metaTags(
                {
                  path: page.path,
                  type: "website",
                  title: page.title,
                  description: page.description,
                },
                origin,
              ),
            ),
          ),
          Effect.map((html) => [page.path, html] as const),
        );
      },
    );
    const pricing = yield* HtmlServer.renderToHtml(
      PricingPage,
      { links, billing: settings.billing === true, signUpOpen },
      options,
    ).pipe(
      Effect.flatMap(
        finished(
          "pricing",
          "",
          metaTags(
            { path: "/pricing", type: "website", ...pricingHead },
            origin,
          ),
        ),
      ),
    );
    const policyPages = yield* Effect.forEach(
      [
        "privacy",
        "terms",
        "status",
        "security",
        "reliability",
        "support",
        "changelog",
      ] as const,
      (policy) => {
        const { title, description } = policies[policy];
        const path = links[policy];
        return HtmlServer.renderToHtml(
          PolicyPage,
          { links, signUpOpen, policy },
          options,
        ).pipe(
          Effect.flatMap(
            finished(
              policy,
              "",
              metaTags({ path, type: "website", title, description }, origin),
            ),
          ),
          Effect.map((html) => [path, html] as const),
        );
      },
    );
    const notFound = yield* HtmlServer.renderToHtml(
      NotFoundPage,
      { links, signUpOpen },
      options,
    ).pipe(Effect.flatMap(finished("not-found")));
    const DocsPage = makeDocsPage(manifest);
    const docsPages: Array<readonly [string, string]> = [];
    for (const page of manifest.pages) {
      const meta = metaTags(
        {
          path: page.path,
          type: "article",
          markdown: markdownPath(page.path),
          ...docsHead(manifest, page),
        },
        origin,
      );
      docsPages.push([
        page.path,
        yield* HtmlServer.renderToHtml(
          DocsPage,
          { links, path: page.path, signUpOpen },
          options,
        ).pipe(
          Effect.flatMap(
            finished(`docs ${page.path}`, Head.docsScriptTag, meta),
          ),
        ),
      ]);
    }
    const pages = new Map([
      ["/", home],
      ["/start", start],
      ["/pricing", pricing],
      ...tools,
      ...policyPages,
      ...docsPages,
    ]);
    const scripted = new Set(docsPages.map(([path]) => path));
    if (settings.analytics) {
      for (const [path, html] of pages) {
        // The verifier accepts signing secrets. Keep its no-connect policy even with analytics enabled.
        if (path === "/tools" || path.startsWith("/tools/")) continue;
        pages.set(path, html.replace("</head>", Head.analyticsTag + "</head>"));
        scripted.add(path);
      }
    }
    return {
      pages,
      texts: new Map([
        [SiteLlms.llmsTxtPath, SiteLlms.llmsTxt(manifest, site)],
        [SiteLlms.llmsFullTxtPath, SiteLlms.llmsFullTxt(manifest, site)],
        [llmsTxtPath, llmsTxt(manifest, { origin: site })],
        [robotsPath, robots(origin)],
        ...(site === IndexNow.origin
          ? [[IndexNow.path, IndexNow.key] as const]
          : []),
      ]),
      // The sitemap lists `pages` alone: a page's Markdown is an
      // alternate of it, and the HTML is the address to index.
      markdown: new Map(
        manifest.pages.map(
          (page) =>
            [
              markdownPath(page.path),
              {
                body: pageMarkdown(manifest, page, { origin: site }),
                canonical: Option.match(origin, {
                  onNone: () => null,
                  onSome: (whole) => `${whole}${page.path}`,
                }),
              },
            ] as const,
        ),
      ),
      xml: Option.match(origin, {
        onNone: () => new Map(),
        onSome: (site) =>
          new Map([[sitemapPath, sitemap(site, Array.from(pages.keys()))]]),
      }),
      scripted,
      notFound,
    };
  });
