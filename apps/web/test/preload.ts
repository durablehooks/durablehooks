/**
 * Loaded before the unit tests (`bunfig.toml`): compiles the docs into the
 * manifest `site/DocsManifest.ts` imports, as `Build.ts` does before the
 * stack starts. The file is generated, not committed, so without this a
 * fresh checkout's tests would have nothing to import. A page that does not
 * compile stops the tests here, with its file and line.
 */
import { buildDocs } from "../src/Build.ts";

await buildDocs();
