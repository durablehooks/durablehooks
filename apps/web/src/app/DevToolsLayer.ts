/**
 * The devtools for the dashboard: Effect UI's inspector panel in a corner of
 * the page, reporting to the server `bun run devtools` runs.
 *
 * `main.ts` loads this module only in a bundle built with
 * `DURABLEHOOKS_DEVTOOLS` on. Any other bundle leaves it out, so a
 * deployed dashboard does not carry it. What it shows and leaves out is
 * set in `../DevTools.ts`, which the server reads too.
 *
 * The page keeps trying to reach the server when it is not running, and
 * works as before meanwhile: the panel reads the page's own log.
 */
import { DevTools } from "@effect/ui-devtools";
import * as Setting from "../DevTools.ts";

export const layer = DevTools.layer({
  position: "BottomRight",
  server: Setting.server,
  fields: Setting.fields,
  exclude: Setting.exclude,
});
