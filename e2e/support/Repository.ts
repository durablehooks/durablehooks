/**
 * Where things are in this checkout, for code that treats Durablehooks from
 * outside: it runs the checkout's commands by path and reads what they leave
 * in `.alchemy/`, and imports nothing from it.
 */
import { join } from "node:path";

export const root = new URL("../..", import.meta.url).pathname.replace(
  /\/$/,
  "",
);

/** Alchemy's state, bundles, logs and local simulator data. Gitignored. */
export const alchemy = join(root, ".alchemy");

/** What each end-to-end run has started, so a later run can clean up after it. */
export const ledger = join(alchemy, "e2e");

/** `dh`, run from source the way `bun dh` runs it. */
export const cli = join(root, "apps/cli/src/main.ts");

/** Acme, the world server. */
export const acme = join(root, "e2e/acme.ts");

/** Stages this harness starts all begin with this, and nothing else's do. */
export const stagePrefix = "e2e_";
