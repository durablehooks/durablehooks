/**
 * Builds the dashboard for the browser into `dist/`, laid out as it is
 * served: the web Worker's static assets are this directory, so
 * `dist/app/assets/main.js` is `/app/assets/main.js`.
 *
 * `alchemy.run.ts` runs it before the stack is planned, so every way of
 * starting the stack (`bun run dev`, a deploy, each test layer) serves a
 * dashboard built from the source beside it. Run it by hand with
 * `bun run build`, or with `--watch` to build again as the source changes:
 * a running `bun run dev` serves the new files on the next reload.
 *
 * This module runs in Bun and is never part of the bundle it builds.
 */
import { watch } from "node:fs";

const root = new URL("..", import.meta.url).pathname;
const source = `${root}src`;
const out = `${root}dist/app/assets`;

export interface Built {
  /** The bundle's size in bytes, and its size as a browser downloads it. */
  readonly bytes: number;
  readonly gzipped: number;
}

/** Builds the script and the stylesheet. Rejects when the build fails. */
export const build = async (): Promise<Built> => {
  const result = await Bun.build({
    entrypoints: [`${source}/main.ts`],
    outdir: out,
    target: "browser",
    format: "esm",
    minify: true,
    sourcemap: "linked",
    // Effect UI's builds without its development checks and hot reload.
    conditions: ["production"],
    define: { "process.env.NODE_ENV": '"production"' },
  });
  if (!result.success) {
    throw new AggregateError(result.logs, "The dashboard did not build.");
  }
  await Bun.write(`${out}/main.css`, Bun.file(`${source}/styles.css`));

  const [script] = result.outputs.filter(
    (output) => output.kind === "entry-point",
  );
  const bytes = new Uint8Array((await script?.arrayBuffer()) ?? []);
  return { bytes: bytes.byteLength, gzipped: Bun.gzipSync(bytes).byteLength };
};

if (import.meta.main) {
  const report = async () => {
    try {
      const built = await build();
      console.log(
        `dashboard: ${(built.bytes / 1024).toFixed(0)} KB, ${(built.gzipped / 1024).toFixed(0)} KB gzipped`,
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
    console.log("dashboard: watching for changes");
  }
}
