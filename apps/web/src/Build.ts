/**
 * Builds what the web Worker serves that is not its own code, in two
 * places.
 *
 * Into `dist/`, laid out as it is served: the web Worker's static assets
 * are this directory, so `dist/assets/main.css` is `/assets/main.css`.
 * There are four files: the stylesheet, which the public site, the docs and
 * the dashboard share; the dashboard's script; the docs' script
 * (`docs.js`, the kit's browser entry: search, copying code, the outline);
 * and the docs' search index (`docs-search.json`), which that script
 * fetches when search is first opened. The rest of the site has no script.
 *
 * Into `generated/docs-manifest.json`: the docs, compiled from the Markdown
 * in `content/docs/` by the docs kit, for the Worker to bundle and render
 * (`site/DocsManifest.ts`). A page that does not compile (a broken link, a
 * page missing from the navigation) fails the build, with its file and
 * line.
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
import { site } from "./site/Docs.ts";

const root = new URL("..", import.meta.url).pathname;
const source = `${root}src`;
const out = `${root}dist/assets`;

/** Where the docs' Markdown is. */
export const docsContent = `${root}content/docs`;

/** Where the compiled docs are written, for `site/DocsManifest.ts`. */
export const docsManifest = `${root}generated/docs-manifest.json`;

/** Where the docs' search index is written: `/assets/docs-search.json`. */
export const docsSearchIndex = `${out}/docs-search.json`;

/** The docs script's source: the kit's browser entry. */
const docsScript = new URL(
  import.meta.resolve("@durablehooks/docs-kit/client/docs"),
).pathname;

/**
 * Compiles the docs and writes their manifest. Rejects with the kit's
 * `CompileError` when a page does not compile.
 */
export const buildDocs = (): Promise<number> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const manifest = yield* compileDirectory(site, docsContent);
      yield* writeManifest(manifest, docsManifest);
      yield* Effect.promise(() =>
        Bun.write(docsSearchIndex, JSON.stringify(buildIndex(manifest))),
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
}

export interface Options {
  /**
   * Whether the dashboard's script carries Effect UI's devtools, as
   * `DURABLEHOOKS_DEVTOOLS` says (`DevTools.ts`). Off unless set.
   */
  readonly devtools?: boolean;
}

/**
 * Builds the docs' manifest, then the script and the stylesheet. Rejects
 * when either fails.
 */
export const build = async (options: Options = {}): Promise<Built> => {
  const docs = await buildDocs();
  const result = await Bun.build({
    // The stylesheet is an entry of its own: nothing imports it, so the
    // same source renders on a server and in a test with no CSS in sight.
    entrypoints: [
      `${source}/app/main.ts`,
      docsScript,
      `${source}/styles/main.css`,
    ],
    outdir: out,
    naming: { entry: "[name].[ext]" },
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
        String(options.devtools === true),
      ),
    },
  });
  if (!result.success) {
    throw new AggregateError(result.logs, "The web module did not build.");
  }

  const size = async (name: string): Promise<number> => {
    const output = result.outputs.find((each) => each.path.endsWith(name));
    return Bun.gzipSync(new Uint8Array((await output?.arrayBuffer()) ?? []))
      .byteLength;
  };
  return {
    script: await size("main.js"),
    styles: await size("main.css"),
    docsScript: await size("docs.js"),
    searchIndex: Bun.gzipSync(await Bun.file(docsSearchIndex).bytes())
      .byteLength,
    docs,
  };
};

if (import.meta.main) {
  const report = async () => {
    try {
      // The same switch the stack reads, so a rebuild by hand matches it.
      const built = await build({
        devtools: process.env.DURABLEHOOKS_DEVTOOLS === "true",
      });
      console.log(
        `web: script ${(built.script / 1024).toFixed(0)} KB, styles ${(built.styles / 1024).toFixed(0)} KB, docs script ${(built.docsScript / 1024).toFixed(1)} KB, search index ${(built.searchIndex / 1024).toFixed(1)} KB, gzipped; ${built.docs} docs pages`,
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
