/**
 * The docs as the build compiled them: the manifest `Build.ts` writes to
 * `generated/docs-manifest.json`, decoded once, when this module loads.
 *
 * The file is generated, not committed. `Build.ts` writes it before the
 * stack is planned, so the web Worker bundles a manifest built from the
 * Markdown beside it, and the unit tests' preload writes it before they run
 * (`test/preload.ts`). Its type is declared in `src/generated.d.ts` as
 * `unknown`, so a checkout that has never built still typechecks, and what
 * the pages get is what the decode says, never what a JSON file was
 * guessed to hold.
 */
import * as Manifest from "@durablehooks/docs-kit/Manifest";
import encoded from "../../generated/docs-manifest.json" with { type: "json" };

export const manifest: Manifest.Manifest = Manifest.decode(encoded);
