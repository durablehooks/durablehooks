/**
 * The dashboard's one document. The dashboard is a single-page app: every
 * address under `/app` gets this same HTML, and the script it loads decides
 * what to show from the address.
 *
 * The script and the stylesheet are static assets, built from
 * `apps/dashboard` and served before this Worker runs. So a request that
 * reaches here under `/app/assets/` named a file that does not exist.
 *
 * The document says where webhooks are sent, in a `meta` element, because
 * nothing else can tell the dashboard: the API does not know where ingest
 * is served.
 */
import { escape } from "./Html.ts";
import type { Reply } from "./Site.ts";

/** The name of the `meta` element that carries the ingest address. */
export const ingestMeta = "durablehooks-ingest";

/**
 * Scripts and stylesheets from this origin only, Geist from Google Fonts,
 * and nothing to connect to but this origin, which forwards the API's paths.
 *
 * `style` attributes are allowed, where a `<style>` element or a stylesheet
 * from elsewhere is not: the dashboard sizes the bars of its chart with
 * them, and its framework hides the element that announces a new page to a
 * screen reader with one. A `style` attribute can run nothing.
 */
export const contentSecurityPolicy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "style-src-attr 'unsafe-inline'",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const headers: Readonly<Record<string, string>> = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": contentSecurityPolicy,
  // Never stored: the document names the script by a fixed address, and a
  // new deploy must show at once.
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "strict-transport-security": "max-age=31536000",
  "cross-origin-opener-policy": "same-origin",
  "permissions-policy":
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
};

const document = (ingestOrigin: string | null): string => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <meta name="${ingestMeta}" content="${escape(ingestOrigin ?? "")}" />
    <title>Durablehooks</title>
    <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='9' fill='%23171717'/%3E%3Cg transform='translate(6 6) scale(1.25)' fill='none' stroke='%23fff' stroke-width='1.8' stroke-linecap='round'%3E%3Cpath d='M6 3.2v6.3a3 3 0 0 0 6 0V8.2'/%3E%3Ccircle cx='6' cy='3.2' r='.6' fill='%23fff'/%3E%3C/g%3E%3C/svg%3E" />
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link
      rel="stylesheet"
      href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&amp;family=Geist+Mono:wght@400;500&amp;display=swap"
    />
    <link rel="stylesheet" href="/app/assets/main.css" />
  </head>
  <body>
    <div id="app"></div>
    <noscript>The Durablehooks dashboard needs JavaScript.</noscript>
    <script type="module" src="/app/assets/main.js"></script>
  </body>
</html>
`;

export interface AppShell {
  /** The reply to a request under `/app`, or `null` for any other path. */
  readonly respond: (request: {
    readonly method: string;
    readonly path: string;
  }) => Reply | null;
}

/**
 * The shell for a stack whose ingest Worker is served at `ingestOrigin`,
 * such as `https://in.example.com`. `null` when that is not known: the
 * dashboard then shows the path webhooks are sent to, without an origin.
 */
export const make = (options: {
  readonly ingestOrigin: string | null;
}): AppShell => {
  const body = document(options.ingestOrigin);
  return {
    respond: ({ method, path }) => {
      if (path !== "/app" && !path.startsWith("/app/")) {
        return null;
      }
      if (path.startsWith("/app/assets/")) {
        return {
          status: 404,
          headers: { "cache-control": "no-store" },
          body: null,
        };
      }
      if (method !== "GET" && method !== "HEAD") {
        return {
          status: 405,
          headers: { allow: "GET, HEAD", "cache-control": "no-store" },
          body: null,
        };
      }
      return { status: 200, headers, body: method === "HEAD" ? null : body };
    },
  };
};
