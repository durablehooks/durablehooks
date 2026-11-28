/**
 * The devtools' server, as `bun run devtools` runs it: the MCP endpoint
 * agents use (`/mcp`, `effect-ui` in `.mcp.json`), and a page at its root
 * that shows the newest session.
 *
 * It is Effect UI's own server, started here rather than with its
 * `effect-ui-devtools` command so that it takes its port and fields from
 * `DevTools.ts`, where the page takes them.
 *
 * `--dispatch` (`bun run devtools:dispatch`) lets an agent send messages to
 * a screen. Each runs the screen's real update and Commands, against
 * whichever stack the page is on, so it is off unless asked for.
 *
 * Leave it running across restarts of the stack: it keeps the log of pages
 * that have closed, and an agent's MCP client connects to it once, when
 * the agent starts. This module runs in Bun and is never part of a bundle.
 */
import { NodeRuntime } from "@effect/platform-node";
import { DevToolsServer } from "@effect/ui-devtools/node";
import { Effect, Layer } from "effect";
import * as DevTools from "./DevTools.ts";

const options = {
  port: DevTools.port,
  fields: DevTools.fields,
  dispatch: process.argv.includes("--dispatch"),
};

const announce = Effect.sync(() => {
  const url = DevToolsServer.url(options);
  console.log(`devtools: ${url}, and ${url}/mcp for agents`);
  console.log(
    options.dispatch
      ? "devtools: dispatch is on: agents can send messages to a screen"
      : "devtools: dispatch is off (bun run devtools:dispatch to turn it on)",
  );
});

NodeRuntime.runMain(
  Layer.launch(
    Layer.effectDiscard(announce).pipe(
      Layer.provideMerge(DevToolsServer.layer(options)),
    ),
  ),
);
