/**
 * Where a stack under test keeps its Workers' bundles, so the next stack
 * started from the same source does not bundle them again.
 *
 * Bundling the dozen Workers is most of a stack's start: measured, about
 * eight seconds of work locally (each Worker 0.6 to 1.1 s alone, never much
 * faster side by side, since rolldown's plugins share one thread), and most
 * of the half-minute a lane's deploy takes on CI and of the minute and a
 * half before the first journey. `ALCHEMY_DEV_BUNDLE_CACHE` turns on a
 * cache in our patch of `@alchemy.run/cloudflare`
 * (`patches/@alchemy.run%2Fcloudflare@*.patch`, `DevBundleCache.ts`): each
 * Worker is built once, with no watcher, and its output kept under a key
 * of its options (the stage left out, so every lane and stack shares it),
 * the lockfile and patches, and checked against the content of every file
 * it was built from. Stacks starting at once build a Worker once between
 * them. A stack deployed to Cloudflare never reads it: only local dev
 * bundles this way.
 *
 * So integration lanes and the end-to-end stacks a run starts set it.
 * `bun run e2e:up` and `bun run dev` do not: they follow edits, which a
 * stack built once does not.
 */
import { join } from "node:path";
import { alchemy } from "./StageFiles.ts";

/** The setting, read by the patched source when a Worker is first served. */
export const setting = "ALCHEMY_DEV_BUNDLE_CACHE";

/**
 * In `.alchemy/`, which is gitignored and never a stage's: one file per
 * Worker, replaced when its source changes, so it stays the size of one
 * set of bundles.
 */
export const directory = join(alchemy, "bundle-cache");
