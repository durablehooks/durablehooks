/**
 * The docs as the build compiled them: the manifest `Build.ts` writes to
 * `generated/docs-manifest.json`, read and decoded the first time the
 * pages are rendered.
 *
 * The file is generated, not committed, and it is imported only when
 * `load` runs, never when this module loads. That matters because
 * `alchemy.run.ts` imports the web Worker, and so this module, before it
 * has run `Build.ts`: a fresh checkout planning its first stack (a deploy
 * in CI, `bun run dev`, the integration tests) has no manifest yet, and an
 * import at the top of this file would stop it there. By the time the
 * Worker is bundled the build has run, so the bundle carries the manifest
 * compiled from the Markdown beside it; the unit tests' preload writes it
 * before they run (`test/preload.ts`).
 *
 * Its type is declared in `src/generated.d.ts` as `unknown`, so a checkout
 * that has never built still typechecks, and what the pages get is what
 * the decode says, never what a JSON file was guessed to hold.
 */
import * as Manifest from "@durablehooks/docs-kit/Manifest";
import { Effect } from "effect";

/**
 * The compiled docs. A manifest that is missing or does not decode is our
 * own build gone wrong, so it is a defect.
 */
export const load: Effect.Effect<Manifest.Manifest> = Effect.promise(
  () =>
    import("../../generated/docs-manifest.json", { with: { type: "json" } }),
).pipe(Effect.map((module) => Manifest.decode(module.default)));
