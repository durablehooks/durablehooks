/**
 * The site's pages as finished HTML documents: which page is at which
 * address, each rendered once with Effect UI's server renderer and set in
 * a document.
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
import { HtmlServer } from "@effect/ui/html";
import { Effect } from "effect";
import * as Head from "../Head.ts";
import type { Links } from "./Links.ts";
import { HomePage } from "./pages/HomePage.ts";
import { NotFoundPage } from "./pages/NotFoundPage.ts";
import { PricingPage } from "./pages/PricingPage.ts";

/** The site, rendered: a document for each address, and one for every other. */
export interface Rendered {
  /** By path: `/`, `/pricing`. */
  readonly pages: ReadonlyMap<string, string>;
  readonly notFound: string;
}

/**
 * A rendered page as a whole document. The page's own `head` gives the
 * title, the description and the language; `Head.ts` gives what every
 * document on this origin loads.
 */
const document = (
  page: HtmlServer.Rendered<unknown>,
): string => `<!doctype html>
<html ${page.htmlAttributes}>
  <head>
    ${Head.tags}
    ${page.head}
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
  (name: string) =>
  (rendered: HtmlServer.Rendered<unknown>): Effect.Effect<string> =>
    rendered.model === undefined
      ? Effect.die(new Error(`The site's ${name} page did not render.`))
      : Effect.succeed(document(rendered));

/** Every page, rendered with these links. */
export const render = (links: Links): Effect.Effect<Rendered> =>
  Effect.gen(function* () {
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
    return {
      pages: new Map([
        ["/", home],
        ["/pricing", pricing],
      ]),
      notFound,
    };
  });
