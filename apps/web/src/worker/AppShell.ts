/**
 * The dashboard's one document. The dashboard is a single-page app: every
 * address under `/app` gets this same HTML, and the script it loads decides
 * what to show from the address.
 *
 * The script and the stylesheet are static assets under `/assets/`, built
 * from this package's source and served before this Worker runs. The
 * stylesheet is the public site's too: `Head.ts` holds what both load.
 */
import { HtmlServer } from "@effect/ui/html";
import { Effect, Exit } from "effect";
import { launch } from "../app/Launch.ts";
import { Opening } from "#ui/opening";
import * as DevTools from "../DevTools.ts";
import * as Head from "../Head.ts";
import * as Security from "./Security.ts";
import type { Reply } from "./Site.ts";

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

/**
 * The policy for a dashboard built with the devtools (`../DevTools.ts`),
 * which `alchemy dev` alone serves. Two things are added and nothing else.
 * The devtools panel is a frame written from a string, whose one
 * stylesheet is a `<style>` element; a frame like that is held to this
 * document's policy, so inline stylesheets are allowed. And the page
 * connects to the devtools server on this machine.
 */
export const devToolsContentSecurityPolicy = contentSecurityPolicy
  .replace(
    "style-src 'self' https://fonts.googleapis.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  )
  .replace(
    "connect-src 'self'",
    `connect-src 'self' ${DevTools.connectSources.join(" ")}`,
  );

const headersFor = (policy: string): Readonly<Record<string, string>> => ({
  ...Security.forDocument(policy),
  "content-type": "text/html; charset=utf-8",
  // Never stored: the document names the script by a fixed address, and a
  // new deploy must show at once.
  "cache-control": "no-store",
});

/** Render without a URL or a viewer. The browser reads anything the
 * Worker could not finish within the first paint budget. */
export const render = HtmlServer.renderToHtml(
  launch(Opening),
  {},
  {
    budget: "100 millis",
    static: true,
  },
).pipe(
  Effect.map((page) => {
    if (page.failures.length > 0 || page.model === undefined) {
      throw new Error("The dashboard shell did not render.");
    }
    // A failed read must not be replayed to everyone for the lifetime of
    // this isolate. Leave it to the browser, like a missed deadline.
    return document(
      page.model === "unavailable" ? { ...page, state: {} } : page,
    );
  }),
);

const document = (page?: HtmlServer.Rendered<unknown>) => `<!doctype html>
<html lang="en">
  <head>
    ${Head.tags}
    <title>Durablehooks</title>
  </head>
  <body>
    <div id="app">${page?.html ?? ""}</div>${page === undefined ? "" : `<script type="application/json" id="dashboard-state">${HtmlServer.serializeState(page.state)}</script>`}
    <noscript>The Durablehooks dashboard needs JavaScript.</noscript>
    <script type="module" src="${Head.script}"></script>
  </body>
</html>
`;

export const matches = (path: string) =>
  path === "/app" || path.startsWith("/app/");

export interface AppShell {
  /** The reply to a request under `/app`, or `null` for any other path. */
  readonly respond: (request: {
    readonly method: string;
    readonly path: string;
  }) => Reply | null;
}

/**
 * One document per deployment. The browser asks the API for the stack's
 * addresses (`GetAddresses`) once it knows who is looking.
 */
export const make = (
  options: {
    /** Whether the dashboard was built with the devtools. Off unless set. */
    readonly devtools?: boolean;
    readonly html?: string;
  } = {},
): AppShell => {
  const html = options.html ?? document();
  const headers = headersFor(
    options.devtools === true
      ? devToolsContentSecurityPolicy
      : contentSecurityPolicy,
  );
  return {
    respond: ({ method, path }) => {
      if (!matches(path)) {
        return null;
      }
      if (method !== "GET" && method !== "HEAD") {
        return {
          status: 405,
          headers: {
            ...Security.base,
            allow: "GET, HEAD",
            "cache-control": "no-store",
          },
          body: null,
        };
      }
      return {
        status: 200,
        headers,
        body: method === "HEAD" ? null : html,
      };
    },
  };
};

/**
 * Share a successful render for the lifetime of the isolate. Recover outside
 * the cache so a defect serves the browser-only shell for this request and
 * the next request can try rendering again.
 */
export const cached = (rendered: Effect.Effect<AppShell>, fallback: AppShell) =>
  Effect.gen(function* () {
    const read = yield* Effect.cachedWithTTL(rendered, (exit) =>
      Exit.isSuccess(exit) ? "Infinity" : 0,
    );
    return read.pipe(
      Effect.catchDefect(() =>
        Effect.as(
          Effect.logError("Dashboard render failed, using browser rendering"),
          fallback,
        ),
      ),
    );
  });
