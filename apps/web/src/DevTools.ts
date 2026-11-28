/**
 * Whether the dashboard carries Effect UI's devtools, and where they report.
 *
 * The devtools are an inspector for the dashboard's message log: a panel in
 * the page for a person, and a local MCP server an agent reads the running
 * app through (`bun run devtools`). They are for development only. With
 * them, the page loads a second bundle, styles the panel's frame with an
 * inline stylesheet and connects to the server on this machine. None of that
 * is allowed in a deployed dashboard.
 *
 * One switch, `DURABLEHOOKS_DEVTOOLS`, turns all of it on together. It is
 * read in two places: `alchemy.run.ts`, which builds the bundle with it and
 * refuses it outside `alchemy dev`, and the web Worker, which loosens the
 * document's content security policy to match. `bun run dev` sets it. Nothing
 * else does, so the tests and every deploy build the dashboard without it.
 */
import { Config } from "effect";

/** The switch: off unless `DURABLEHOOKS_DEVTOOLS=true`. */
export const enabled = Config.Boolean("DURABLEHOOKS_DEVTOOLS").pipe(
  Config.withDefault(false),
);

/**
 * Where `bun run devtools` serves: `effect-ui-devtools`'s own default.
 * Fixed rather than configurable. One server takes every stack's pages, as
 * sessions of their own, so two stacks on one machine still need only one.
 */
export const server = "http://127.0.0.1:4774";

/**
 * What the page connects to the server with: its sockets, for the message
 * log and the server's requests. HTTP is listed too, for the address the
 * page is given.
 */
export const connectSources = [server, server.replace(/^http/, "ws")];
