/**
 * Whether the dashboard carries Effect UI's devtools, where they report, and
 * what they record.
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
 *
 * The rest is read by both ends, the page (`app/DevToolsLayer.ts`) and the
 * server (`DevToolsServer.ts`), so they cannot disagree. It is plain data:
 * the Worker and the stack import this module too, and must not bundle the
 * devtools to read a switch.
 */
import { Config } from "effect";

/** The switch: off unless `DURABLEHOOKS_DEVTOOLS=true`. */
export const enabled = Config.Boolean("DURABLEHOOKS_DEVTOOLS").pipe(
  Config.withDefault(false),
);

/**
 * The server's port: `effect-ui-devtools`'s own default. Fixed rather than
 * configurable. One server takes every stack's pages, as sessions of their
 * own, so two stacks on one machine still need only one.
 */
export const port = 4774;

/** Where the server is, for the page. */
export const server = `http://127.0.0.1:${port}`;

/**
 * What the page connects to the server with: its sockets, for the message
 * log and the server's requests. HTTP is listed too, for the address the
 * page is given.
 */
export const connectSources = [server, server.replace(/^http/, "ws")];

/**
 * The fields shown beside each entry, in the panel's timeline and in the
 * rows `list_entries` returns, and which either can filter by: the
 * identifiers a message or a Command's arguments carry at their top level,
 * and the source or destination a list was narrowed to. Only messages and
 * Commands are read, not a query's arguments. Name a new field like these,
 * or add its name, and it shows up.
 */
export const fields = [
  "environmentId",
  "workspaceId",
  "requestId",
  "issueId",
  "keyId",
  "source",
  "destination",
];

/**
 * What is not recorded. The App's clock ticks every five seconds to keep
 * "5s ago" current, and would soon be most of the log. Leaving it out also
 * leaves out the prop changes it causes below; every Model stays accurate.
 *
 * So does the environment's poll, every five seconds while nothing is
 * pushed (`EnvironmentPage`'s `TickedPoll`). What the watcher says that
 * matters stays: `ChangedFreshness` when the socket is up, lost or given
 * up on, and `HeardChanges`, at most one a second, when something
 * happened. A frame is never a message of its own.
 *
 * And a request's countdown to a delivery's next attempt, once a second
 * while one waits (`RequestPage`'s `Ticked`).
 */
export const exclude = [
  { tag: "Ticked", component: "App" },
  { tag: "TickedPoll", component: "EnvironmentPage" },
  { tag: "FinishedReading", component: "EnvironmentPage" },
  { tag: "Ticked", component: "RequestPage" },
];
