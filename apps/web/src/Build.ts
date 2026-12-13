/**
 * Builds what a browser downloads, into two directories laid out as they
 * are served, and the docs the web Worker renders. Each directory is one
 * Worker's static assets, so `dist/assets/main.css` is `/assets/main.css`
 * on the web Worker's origin.
 *
 * - `dist/`, for the web Worker. At its root, `favicon.ico`, the mark as
 *   an icon file for what asks for that address blindly.
 *   Under `assets/`, the icons and social preview, the stylesheet,
 *   which the public site, the docs and the dashboard share; the
 *   dashboard's script; the docs' script (`docs.js`, the kit's browser
 *   entry: search, copying code, the outline); and the docs' search index
 *   (`docs-search.json`), which that script fetches when search is first
 *   opened. Quickstart copies the docs’ agent prompts and the inbox copies its URL. The dashboard's script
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
 * A file is written only where what was built differs from what is there
 * (`writeChanged`): a running stack watches what it bundles, so a build
 * that changed nothing changes nothing, and stacks started side by side
 * (the integration lanes) do not make each other rebuild. Each is written
 * beside its place and renamed into it, so a Worker serving it never reads
 * one half written.
 *
 * This module runs in Bun and is never part of the bundle it builds.
 */
import { watch } from "node:fs";
import { mkdir, mkdtemp, readdir, rename, rm, rmdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  compileDirectory,
  writeManifest,
} from "@durablehooks/docs-kit/Directory";
import { buildIndex } from "@durablehooks/docs-kit/Search";
import tailwind from "bun-plugin-tailwind";
import { Effect } from "effect";
import { site } from "./site/Docs.ts";
import * as Favicon from "./worker/Favicon.ts";

const root = new URL("..", import.meta.url).pathname;
const brand = `${root}brand`;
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

/**
 * Writes `bytes` to `path` unless it holds them already, through a file
 * beside it renamed into place.
 */
const writeChanged = async (path: string, bytes: Uint8Array) => {
  const file = Bun.file(path);
  if ((await file.exists()) && Bun.deepEquals(await file.bytes(), bytes)) {
    return;
  }
  await mkdir(dirname(path), { recursive: true });
  const beside = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}`;
  await Bun.write(beside, bytes);
  await rename(beside, path);
};

/** The web Worker's assets directory under `into`. */
const webAssets = (into: string) => `${into}/${webDirectory}/assets`;

/**
 * Compiles the docs and writes their manifest, and their search index
 * among the web Worker's assets under `into` (this package unless given).
 * Rejects with the kit's `CompileError` when a page does not compile.
 */
export const buildDocs = (into: string = root) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const manifest = yield* compileDirectory(site, docsContent);
      yield* writeManifest(manifest, docsManifest);
      yield* Effect.promise(() =>
        writeChanged(
          `${webAssets(into.replace(/\/+$/, ""))}/${searchIndexName}`,
          new TextEncoder().encode(JSON.stringify(buildIndex(manifest))),
        ),
      );
      return manifest;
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
  /** The self-hosted stack has no operator origin. */
  readonly admin?: boolean;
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

/**
 * One bundle: its scripts and the stylesheet, into one directory. Built
 * into a directory of its own first, then copied where it differs. That
 * directory is outside the Worker's assets (`dist.building/` beside
 * `dist/`), since a Worker serves its directory whole and a build cut
 * short leaves it behind; and at the same depth as `out`, so the source
 * maps' paths are the same.
 */
const bundle = async (options: {
  readonly scripts: ReadonlyArray<string>;
  readonly out: string;
  readonly naming: string;
  readonly devtools: boolean;
  readonly analytics: string;
  readonly prompts?: { readonly receive: string; readonly send: string };
}) => {
  const scratch = `${dirname(options.out)}.building`;
  await mkdir(scratch, { recursive: true });
  const built = await mkdtemp(join(scratch, `${basename(options.out)}-`));
  try {
    return await bundleInto(built, options);
  } finally {
    await rm(built, { recursive: true, force: true });
    // Left while another build is using it.
    await rmdir(scratch).catch(() => undefined);
  }
};

const bundleInto = async (
  built: string,
  options: Parameters<typeof bundle>[0],
) => {
  const result = await Bun.build({
    external: ["/assets/webhook-flow.svg"],
    // The stylesheet is an entry of its own: nothing imports it, so the
    // same source renders on a server and in a test with no CSS in sight.
    entrypoints: [...options.scripts, `${source}/styles/main.css`],
    outdir: built,
    naming: { entry: options.naming },
    target: "browser",
    format: "esm",
    minify: true,
    sourcemap: "linked",
    plugins: [tailwind],
    // Effect UI's builds without its development checks and hot reload.
    conditions: ["production"],
    define: {
      ...(options.prompts
        ? { DURABLEHOOKS_AGENT_PROMPTS: JSON.stringify(options.prompts) }
        : {}),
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
  for (const entry of await readdir(built, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (entry.isFile()) {
      const from = join(entry.parentPath, entry.name);
      await writeChanged(
        join(options.out, from.slice(built.length + 1)),
        await Bun.file(from).bytes(),
      );
    }
  }
  return async (name: string): Promise<number> => {
    const output = result.outputs.find((each) => each.path.endsWith(name));
    const copy =
      output === undefined
        ? undefined
        : Bun.file(join(options.out, output.path.slice(built.length + 1)));
    return Bun.gzipSync((await copy?.bytes()) ?? new Uint8Array()).byteLength;
  };
};

/**
 * Builds the docs' manifest, then both directories. Rejects when any of
 * them fails.
 */
export const build = async (options: Options = {}): Promise<Built> => {
  const into = (options.into ?? root).replace(/\/+$/, "");
  const manifest = await buildDocs(into);
  // Embed only the two public prompts. Copying never fetches a document
  // or depends on the network during the browser’s clipboard gesture.
  const prompt = (path: string) => {
    const blocks = manifest.pages
      .find((page) => page.path === path)
      ?.code.filter((block) => block.title === "Agent prompt");
    const content = blocks?.[0]?.tokens
      .map((token) => token.text)
      .join("")
      .trim();
    if (blocks?.length !== 1 || !content)
      throw new Error("Expected one agent prompt in " + path);
    return content;
  };
  // Only the public site advertises a social card. Both origins use the same icons.
  const asset = async (name: string) => Bun.file(join(brand, name)).bytes();
  await writeChanged(
    join(into, webDirectory, Favicon.fileName),
    await asset(Favicon.fileName),
  );
  await writeChanged(
    join(webAssets(into), "social.png"),
    await asset("social.png"),
  );
  await writeChanged(
    join(webAssets(into), "webhook-flow.svg"),
    await asset("webhook-flow.svg"),
  );
  for (const directory of [webDirectory, adminDirectory]) {
    const assets = join(into, directory, "assets");
    await writeChanged(join(assets, "orbit.svg"), await asset("favicon.svg"));
    await writeChanged(
      join(assets, "apple-touch-icon.png"),
      await asset("apple-touch-icon.png"),
    );
  }
  // Builds update assets in place. Turning analytics off must also remove
  // the optional entry and source map left by a previous enabled build.
  const analytics = options.analytics?.trim() ?? "";
  if (!analytics) {
    for (const suffix of ["", ".map"]) {
      await rm(join(webAssets(into), "siteAnalytics.js" + suffix), {
        force: true,
      });
    }
  }
  const [web, admin] = await Promise.all([
    bundle({
      scripts: [
        `${source}/app/main.ts`,
        ...(analytics ? [`${source}/siteAnalytics.ts`] : []),
        `${source}/inbox.ts`,
        `${source}/tools.ts`,
        `${source}/quickstart.ts`,
        docsScript,
      ],
      prompts: {
        receive: prompt("/docs/local-development"),
        send: prompt("/docs/sending"),
      },
      out: webAssets(into),
      naming: "[name].[ext]",
      devtools: options.devtools === true,
      analytics,
    }),
    options.admin === false
      ? undefined
      : bundle({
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
    docs: manifest.pages.length,
    admin: admin ? await admin("admin.js") : 0,
  };
};

if (import.meta.main) {
  const report = async () => {
    try {
      // The same switch the stack reads, so a rebuild by hand matches it.
      const built = await build({
        admin: await Bun.file(`${source}/admin/main.ts`).exists(),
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
    for (const directory of [source, docsContent, brand]) {
      watch(directory, { recursive: true }, () => {
        clearTimeout(pending);
        pending = setTimeout(() => void report(), 100);
      });
    }
    console.log("web: watching for changes");
  }
}
