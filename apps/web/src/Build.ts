/**
 * Builds what a browser downloads, into two directories laid out as they
 * are served. Each is one Worker's static assets, so `dist/assets/main.css`
 * is `/assets/main.css` on the web Worker's origin.
 *
 * - `dist/`, for the web Worker: the stylesheet, which the public site and
 *   the dashboard share, and the dashboard's script. The public site has no
 *   script.
 * - `dist-admin/`, for the admin Worker: the control plane's script and the
 *   same stylesheet, built again, as `admin.js` and `admin.css`. It is a
 *   directory of its own so that nothing of the control plane can be
 *   downloaded from the public origin: the web Worker never serves it.
 *
 * `alchemy.run.ts` runs it before the stack is planned, so every way of
 * starting the stack (`bun run dev`, a deploy, each test layer) serves
 * files built from the source beside it. Run it by hand with
 * `bun run build`, or with `--watch` to build again as the source changes:
 * a running `bun run dev` serves the new files on the next reload.
 *
 * This module runs in Bun and is never part of the bundle it builds.
 */
import { watch } from "node:fs";
import tailwind from "bun-plugin-tailwind";

const root = new URL("..", import.meta.url).pathname;
const source = `${root}src`;

/** The web Worker's static assets, under this package. */
export const webDirectory = "dist";

/** The admin Worker's static assets, under this package. */
export const adminDirectory = "dist-admin";

export interface Built {
  /** The size of each file as a browser downloads it, in bytes. */
  readonly script: number;
  readonly styles: number;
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
   * Where the two directories are written: this package, unless a test
   * builds somewhere of its own.
   */
  readonly into?: string;
}

/** One bundle: a script and the stylesheet, into one directory. */
const bundle = async (options: {
  readonly script: string;
  readonly out: string;
  readonly naming: string;
  readonly devtools: boolean;
}) => {
  const result = await Bun.build({
    // The stylesheet is an entry of its own: nothing imports it, so the
    // same source renders on a server and in a test with no CSS in sight.
    entrypoints: [options.script, `${source}/styles/main.css`],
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

/** Builds both directories. Rejects when either build fails. */
export const build = async (options: Options = {}): Promise<Built> => {
  const into = (options.into ?? root).replace(/\/+$/, "");
  const [web, admin] = await Promise.all([
    bundle({
      script: `${source}/app/main.ts`,
      out: `${into}/${webDirectory}/assets`,
      naming: "[name].[ext]",
      devtools: options.devtools === true,
    }),
    bundle({
      script: `${source}/admin/main.ts`,
      out: `${into}/${adminDirectory}/assets`,
      // `admin.js` and `admin.css`, so neither is ever taken for the
      // dashboard's files of the same names.
      naming: "admin.[ext]",
      // The control plane carries no devtools (`admin/main.ts`).
      devtools: false,
    }),
  ]);
  return {
    script: await web("main.js"),
    styles: await web("main.css"),
    admin: await admin("admin.js"),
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
        `web: script ${(built.script / 1024).toFixed(0)} KB, styles ${(built.styles / 1024).toFixed(0)} KB, control plane ${(built.admin / 1024).toFixed(0)} KB, gzipped`,
      );
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    }
  };
  await report();
  if (process.argv.includes("--watch")) {
    let pending: ReturnType<typeof setTimeout> | undefined;
    watch(source, { recursive: true }, () => {
      clearTimeout(pending);
      pending = setTimeout(() => void report(), 100);
    });
    console.log("web: watching for changes");
  }
}
