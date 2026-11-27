/**
 * What every page of the site shares: the document head, the site header
 * (the dashboard's top bar, signed out) and the footer. A page supplies its
 * title and its `<main>`.
 *
 * The head loads only same-origin files and Geist from Google Fonts, the
 * two things the content security policy in `Site.ts` allows.
 */
import * as Assets from "./Assets.ts";
import { footerLinks, nav } from "./Content.ts";
import { escape, icon } from "./Html.ts";
import type { LinkName, Links } from "./Links.ts";

const fonts =
  "https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&family=Geist+Mono:wght@400;500&display=swap";

const header = (links: Links, current: LinkName | undefined): string => {
  const items = nav
    .map((item) => {
      const classes = item.optional ? ' class="opt"' : "";
      const here = item.link === current ? ' aria-current="page"' : "";
      return `<a${classes} href="${escape(links[item.link])}"${here}>${escape(item.label)}</a>`;
    })
    .join("\n      ");
  return `<header class="site">
    <a class="brand" href="${escape(links.home)}">
      <span class="mark">${icon(Assets.sprite.path, "i-hook", { size: 15 })}</span>
      Durablehooks
    </a>
    <nav aria-label="Site">
      ${items}
    </nav>
    <span class="spacer"></span>
    <a class="signin-link" href="${escape(links.signIn)}">Sign in</a>
    <a class="btn primary" href="${escape(links.signUp)}">Get started</a>
  </header>`;
};

const footer = (links: Links): string => {
  const items = footerLinks
    .map(
      (item) =>
        `<a href="${escape(links[item.link])}">${escape(item.label)}</a>`,
    )
    .join("\n      ");
  return `<footer class="sitefoot">
    <div class="wrap">
      <span class="mark small">${icon(Assets.sprite.path, "i-hook", { size: 12 })}</span>
      <span>Webhooks on Durable Objects.</span>
      <span class="spacer"></span>
      ${items}
    </div>
  </footer>`;
};

export interface Page {
  readonly title: string;
  readonly description: string;
  /** The header link to mark as the current page. */
  readonly current?: LinkName;
  /** The contents of `<main>`. */
  readonly main: string;
  /** Load the live feed's script. */
  readonly script?: boolean;
}

/** A whole HTML document. */
export const document = (links: Links, page: Page): string => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escape(page.title)}</title>
  <meta name="description" content="${escape(page.description)}" />
  <link rel="icon" href="${Assets.icon.path}" type="image/svg+xml" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link rel="stylesheet" href="${escape(fonts)}" />
  <link rel="stylesheet" href="${Assets.stylesheet.path}" />${
    page.script
      ? `\n  <script src="${Assets.liveFeed.path}" defer></script>`
      : ""
  }
</head>
<body class="stage">
  <a class="skip" href="#main">Skip to content</a>
  ${header(links, page.current)}
  <main id="main">
${page.main}
  </main>
  ${footer(links)}
</body>
</html>
`;
