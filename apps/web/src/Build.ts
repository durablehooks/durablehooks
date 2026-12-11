/**
 * Builds what a browser downloads, into two directories laid out as they
 * are served, and the docs the web Worker renders. Each directory is one
 * Worker's static assets, so `dist/assets/main.css` is `/assets/main.css`
 * on the web Worker's origin.
 *
 * - `dist/`, for the web Worker. At its root, `favicon.ico`, the mark as
 *   an icon file for what asks for that address blindly (`FaviconIco.ts`).
 *   Under `assets/`, four files: the stylesheet,
 *   which the public site, the docs and the dashboard share; the
 *   dashboard's script; the docs' script (`docs.js`, the kit's browser
 *   entry: search, copying code, the outline); and the docs' search index
 *   (`docs-search.json`), which that script fetches when search is first
 *   opened. The rest of the site has no script. The dashboard's script
 *   carries the PostHog SDK only when built with a project's token
 *   (`Analytics.ts`); without one it carries nothing of PostHog.
 * - `dist-admin/`, for the admin Worker: the control plane's script and the
 *   same stylesheet, built again, as `admin.js` and `admin.css`. It is a
 *   directory of its own so that nothing of the control plane can be
 *   downloaded from the public origin: the web Worker never serves it.
 * - `generated/docs-manifest.json`: the docs, compiled from the Markdown
 *   in `content/docs/` by the docs kit, for the Worker to bundle and render
 *   (`site/DocsManifest.ts`). A page that does not compile (a broken link,
 *   a page missing from the navigation) fails the build, with its file and
 *   line.
 *
 * `alchemy.run.ts` runs it before the stack is planned, so every way of
 * starting the stack (`bun run dev`, a deploy, each test layer) serves
 * files built from the source beside it. Run it by hand with
 * `bun run build`, or with `--watch` to build again as the source changes:
 * a running `bun run dev` serves the new files on the next reload. The
 * docs, like the site's pages, are part of the Worker, so a change to them
 * shows once the stack is restarted.
 *
 * This module runs in Bun and is never part of the bundle it builds.
 */
import { watch } from "node:fs";
import {
  compileDirectory,
  writeManifest,
} from "@durablehooks/docs-kit/Directory";
import { buildIndex } from "@durablehooks/docs-kit/Search";
import tailwind from "bun-plugin-tailwind";
import { Effect } from "effect";
import * as FaviconIco from "./FaviconIco.ts";
import { site } from "./site/Docs.ts";
import * as Favicon from "./worker/Favicon.ts";

const root = new URL("..", import.meta.url).pathname;
const source = `${root}src`;

/** The web Worker's static assets, under this package. */
export const webDirectory = "dist";

/** The admin Worker's static assets, under this package. */
export const adminDirectory = "dist-admin";

/** Where the docs' Markdown is. */
export const docsContent = `${root}content/docs`;

/** Where the compiled docs are written, for `site/DocsManifest.ts`. */
export const docsManifest = `${root}generated/docs-manifest.json`;

/** The search index's name: `/assets/docs-search.json` on the web origin. */
const searchIndexName = "docs-search.json";

/** Where the docs' search index is written, in this package. */
export const docsSearchIndex = `${root}${webDirectory}/assets/${searchIndexName}`;

/** The docs script's source: the kit's browser entry. */
const docsScript = new URL(
  import.meta.resolve("@durablehooks/docs-kit/client/docs"),
).pathname;

/** The web Worker's assets directory under `into`. */
const webAssets = (into: string) => `${into}/${webDirectory}/assets`;

/**
 * Compiles the docs and writes their manifest, and their search index
 * among the web Worker's assets under `into` (this package unless given).
 * Rejects with the kit's `CompileError` when a page does not compile.
 */
export const buildDocs = (into: string = root): Promise<number> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const manifest = yield* compileDirectory(site, docsContent);
      yield* writeManifest(manifest, docsManifest);
      yield* Effect.promise(() =>
        Bun.write(
          `${webAssets(into.replace(/\/+$/, ""))}/${searchIndexName}`,
          JSON.stringify(buildIndex(manifest)),
        ),
      );
      return manifest.pages.length;
    }),
  );

export interface Built {
  /** The size of each file as a browser downloads it, in bytes. */
  readonly script: number;
  readonly styles: number;
  /** The docs script, likewise. */
  readonly docsScript: number;
  /** The docs' search index, likewise. */
  readonly searchIndex: number;
  /** How many docs pages were compiled. */
  readonly docs: number;
  /** The control plane's script. */
  readonly admin: number;
}

export interface Options {
  /**
   * Whether the dashboard's script carries Effect UI's devtools, as
   * `DURABLEHOOKS_DEVTOOLS` says (`DevTools.ts`). Off unless set.
   */
  readonly devtools?: boolean;
  /**
   * The PostHog project's token the dashboard's script sends its product
   * analytics with, as `DURABLEHOOKS_POSTHOG_KEY` says (`Analytics.ts`).
   * Without one the script carries nothing of PostHog. The control plane's
   * never does.
   */
  readonly analytics?: string;
  /**
   * Where the two directories are written: this package, unless a test
   * builds somewhere of its own. The docs' manifest is always this
   * package's, since the Worker bundles it from there.
   */
  readonly into?: string;
}

/** One bundle: its scripts and the stylesheet, into one directory. */
const bundle = async (options: {
  readonly scripts: ReadonlyArray<string>;
  readonly out: string;
  readonly naming: string;
  readonly devtools: boolean;
  readonly analytics: string;
}) => {
  const result = await Bun.build({
    // The stylesheet is an entry of its own: nothing imports it, so the
    // same source renders on a server and in a test with no CSS in sight.
    entrypoints: [...options.scripts, `${source}/styles/main.css`],
    outdir: options.out,
    naming: { entry: options.naming },
    target: "browser",
    format: "esm",
    minify: true,
    sourcemap: "linked",
    plugins: [tailwind],
    // Effect UI's builds without its development checks and hot reload.
    conditions: ["production"],
    define: {
      "process.env.NODE_ENV": '"production"',
      // A constant, so the branch of `app/main.ts` it rules out is dropped.
      "process.env.DURABLEHOOKS_DEVTOOLS": JSON.stringify(
        String(options.devtools),
      ),
      // Likewise: empty, and `app/main.ts` drops PostHog with its branch.
      "process.env.DURABLEHOOKS_POSTHOG_KEY": JSON.stringify(options.analytics),
    },
  });
  if (!result.success) {
    throw new AggregateError(result.logs, "The web module did not build.");
  }
  return async (name: string): Promise<number> => {
    const output = result.outputs.find((each) => each.path.endsWith(name));
    return Bun.gzipSync(new Uint8Array((await output?.arrayBuffer()) ?? []))
      .byteLength;
  };
};

/**
 * Builds the docs' manifest, then both directories. Rejects when any of
 * them fails.
 */
export const build = async (options: Options = {}): Promise<Built> => {
  const into = (options.into ?? root).replace(/\/+$/, "");
  const docs = await buildDocs(into);
  await Bun.write(
    `${into}/${webDirectory}/${Favicon.fileName}`,
    FaviconIco.ico(),
  );
  const [web, admin] = await Promise.all([
    bundle({
      scripts: [`${source}/app/main.ts`, docsScript],
      out: webAssets(into),
      naming: "[name].[ext]",
      devtools: options.devtools === true,
      analytics: options.analytics?.trim() ?? "",
    }),
    bundle({
      scripts: [`${source}/admin/main.ts`],
      out: `${into}/${adminDirectory}/assets`,
      // `admin.js` and `admin.css`, so neither is ever taken for the
      // dashboard's files of the same names.
      naming: "admin.[ext]",
      // The control plane carries no devtools (`admin/main.ts`), and sends
      // no analytics.
      devtools: false,
      analytics: "",
    }),
  ]);
  return {
    script: await web("main.js"),
    styles: await web("main.css"),
    docsScript: await web("docs.js"),
    searchIndex: Bun.gzipSync(
      await Bun.file(`${webAssets(into)}/${searchIndexName}`).bytes(),
    ).byteLength,
    docs,
    admin: await admin("admin.js"),
  };
};

if (import.meta.main) {
  const report = async () => {
    try {
      // The same switch the stack reads, so a rebuild by hand matches it.
      const built = await build({
        devtools: process.env.DURABLEHOOKS_DEVTOOLS === "true",
        analytics: process.env.DURABLEHOOKS_POSTHOG_KEY ?? "",
      });
      console.log(
        `web: script ${(built.script / 1024).toFixed(0)} KB, styles ${(built.styles / 1024).toFixed(0)} KB, docs script ${(built.docsScript / 1024).toFixed(1)} KB, search index ${(built.searchIndex / 1024).toFixed(1)} KB, control plane ${(built.admin / 1024).toFixed(0)} KB, gzipped; ${built.docs} docs pages`,
      );
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    }
  };
  await report();
  if (process.argv.includes("--watch")) {
    let pending: ReturnType<typeof setTimeout> | undefined;
    for (const directory of [source, docsContent]) {
      watch(directory, { recursive: true }, () => {
        clearTimeout(pending);
        pending = setTimeout(() => void report(), 100);
      });
    }
    console.log("web: watching for changes");
  }
}
