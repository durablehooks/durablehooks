/**
 * Builds what a browser downloads into `dist/`, laid out as it is served:
 * the web Worker's static assets are this directory, so
 * `dist/assets/main.css` is `/assets/main.css`. There are two files: the
 * stylesheet, which the public site and the dashboard share, and the
 * dashboard's script. The public site has no script.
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
const out = `${root}dist/assets`;

export interface Built {
  /** The size of each file as a browser downloads it, in bytes. */
  readonly script: number;
  readonly styles: number;
}

export interface Options {
  /**
   * Whether the dashboard's script carries Effect UI's devtools, as
   * `DURABLEHOOKS_DEVTOOLS` says (`DevTools.ts`). Off unless set.
   */
  readonly devtools?: boolean;
}

/** Builds the script and the stylesheet. Rejects when the build fails. */
export const build = async (options: Options = {}): Promise<Built> => {
  const result = await Bun.build({
    // The stylesheet is an entry of its own: nothing imports it, so the
    // same source renders on a server and in a test with no CSS in sight.
    entrypoints: [`${source}/app/main.ts`, `${source}/styles/main.css`],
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
  return { script: await size("main.js"), styles: await size("main.css") };
};

if (import.meta.main) {
  const report = async () => {
    try {
      // The same switch the stack reads, so a rebuild by hand matches it.
      const built = await build({
        devtools: process.env.DURABLEHOOKS_DEVTOOLS === "true",
      });
      console.log(
        `web: script ${(built.script / 1024).toFixed(0)} KB, styles ${(built.styles / 1024).toFixed(0)} KB, gzipped`,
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
