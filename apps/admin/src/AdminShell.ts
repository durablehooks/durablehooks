/**
 * The control plane's one document. Its app is a single-page app: every
 * address of the admin origin that is not the API (`/v1`), sign-in
 * (`/api/auth`) or a built file (`/assets/`) gets this same HTML, and the
 * script it loads decides what to show from the address. A reload at any
 * address works.
 *
 * The script and the stylesheet are built by `apps/web/src/Build.ts` into
 * `apps/web/dist-admin/assets/`, which is this Worker's static assets and
 * nobody else's, and are served before this Worker runs.
 *
 * What the head loads is kept in step by hand with `apps/web/src/Head.ts`,
 * which the dashboard's document and the site's pages share: this app
 * cannot import that module, since apps do not import each other. Change
 * the font, the icon or the meta tags there, and change them here too.
 */

/** The control plane's built files, as `Build.ts` names them. */
export const script = "/assets/admin.js";
export const stylesheet = "/assets/admin.css";

/** Geist and Geist Mono, in the weights the design uses, as `Head.ts` loads them. */
const fonts =
  "https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&family=Geist+Mono:wght@400;500&display=swap";

/** The tab icon, as `Head.ts` has it: written into the document, so a `data:` image. */
const tabIcon =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='9' fill='%23171717'/%3E%3Cg transform='translate(6 6) scale(1.25)' fill='none' stroke='%23fff' stroke-width='1.8' stroke-linecap='round'%3E%3Cpath d='M6 3.2v6.3a3 3 0 0 0 6 0V8.2'/%3E%3Ccircle cx='6' cy='3.2' r='.6' fill='%23fff'/%3E%3C/g%3E%3C/svg%3E";

/**
 * As strict as the dashboard's policy, and no looser in development: the
 * control plane carries no devtools. Scripts, stylesheets and connections
 * from this origin only, Geist from Google Fonts, and no framing by
 * anyone. `style` attributes are allowed, where a `<style>` element is
 * not: the framework hides the element that announces a new page to a
 * screen reader with one, and the kit places a dialog with them. A `style`
 * attribute can run nothing.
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

export const headers: Readonly<Record<string, string>> = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": contentSecurityPolicy,
  // Never stored: the document names the script by a fixed address, and a
  // new deploy must show at once. Nor kept by anything in between.
  "cache-control": "no-store",
  // Never in a search engine's index, whoever links to it.
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  // Its addresses name tenants' workspaces and people: none is sent on.
  "referrer-policy": "no-referrer",
  "strict-transport-security": "max-age=31536000",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "permissions-policy":
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
};

export const document = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <meta name="robots" content="noindex, nofollow" />
    <link rel="icon" href="${tabIcon}" />
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link rel="stylesheet" href="${fonts.replaceAll("&", "&amp;")}" />
    <link rel="stylesheet" href="${stylesheet}" />
    <title>Control plane · Durablehooks</title>
  </head>
  <body>
    <div id="app"></div>
    <noscript>The Durablehooks control plane needs JavaScript.</noscript>
    <script type="module" src="${script}"></script>
  </body>
</html>
`;

/** Whether a path is one this Worker answers with something else, or nothing. */
const isElsewhere = (path: string): boolean =>
  ["/v1", "/api/auth", "/assets"].some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );

/** What the document's reply is made of. */
export interface Reply {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | null;
}

/**
 * The reply to a request, or `null` when the document is not the answer:
 * a method other than reading, the API, sign-in, or a built file that is
 * not there (a script that asked for one must not be given a page).
 */
export const respond = (request: {
  readonly method: string;
  readonly path: string;
}): Reply | null => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return null;
  }
  if (isElsewhere(request.path)) {
    return null;
  }
  return {
    status: 200,
    headers,
    body: request.method === "HEAD" ? null : document,
  };
};
