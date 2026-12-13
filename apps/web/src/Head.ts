/**
 * What the head of every document on this origin holds, the public site's
 * pages and the dashboard's one document alike: the tab icon, Geist from
 * Google Fonts, and the one stylesheet. It is here once so that the two
 * cannot drift apart, and so that each content security policy has one
 * list of what a document loads to agree with.
 *
 * These are strings for a document that is written on the server. Nothing
 * a browser runs imports this module.
 *
 * The control plane's document, on the admin Worker's origin, loads the
 * same font, icon and meta tags, from `apps/admin/src/AdminShell.ts`. That
 * Worker cannot import this module (apps do not import each other), so the
 * two are kept in step by hand: change one, and change the other.
 */

const entities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Text or an attribute value, made safe to put between tags or quotes. */
export const escape = (value: string): string =>
  value.replace(/[&<>"']/g, (character) => entities[character] ?? character);

/** The stylesheet, built by `Build.ts` and served as a static asset. */
export const stylesheet = "/assets/main.css";

/** The dashboard's script, built and served the same way. */
export const analyticsTag =
  '<script type="module" src="/assets/siteAnalytics.js"></script>';
export const script = "/assets/main.js";

/** Clipboard support for the two pages with the quickstart. */
export const quickstartScriptTag =
  '<script defer src="/assets/quickstart.js"></script>';

/** The docs kit’s search, navigation and code copying. */
export const docsScript = "/assets/docs.js";

/** The docs' search index, which that script fetches. */
export const docsSearchIndex = "/assets/docs-search.json";

/** The tag a docs page loads its script with: from this origin, deferred. */
export const docsScriptTag = `<script defer src="${docsScript}"></script>`;

/** Geist and Geist Mono, in the weights the design uses. */
export const fonts =
  "https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&family=Geist+Mono:wght@400;500&display=swap";

/**
 * The tags themselves, to go first in a `<head>`: the document's encoding
 * and viewport, then what it loads.
 */
export const tags = `<meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <link rel="icon" href="/assets/orbit.svg" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="/assets/apple-touch-icon.png" />
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link rel="stylesheet" href="${escape(fonts)}" />
    <link rel="stylesheet" href="${stylesheet}" />`;
