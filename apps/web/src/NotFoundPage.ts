/**
 * The page for any address the site does not have. It is not in the
 * mockup: it uses the pricing page's heading block, in the same header and
 * footer, and offers the way home.
 */
import { escape } from "./Html.ts";
import * as Layout from "./Layout.ts";
import type { Links } from "./Links.ts";

/** The whole page. */
export const render = (links: Links): string =>
  Layout.document(links, {
    title: "Page not found · Durablehooks",
    description: "There is no page at this address.",
    main: `  <div class="wrap">
    <div class="pagehead notfound">
      <div class="kicker">404</div>
      <h1>Page not found</h1>
      <p class="lede">There is no page at this address.</p>
      <div class="cta">
        <a class="btn primary lg" href="${escape(links.home)}">Back to home</a>
      </div>
    </div>
  </div>`,
  });
