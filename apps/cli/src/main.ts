#!/usr/bin/env bun
/**
 * `dh`, the Durablehooks command line.
 *
 * It is a client of the management API and nothing more: every command calls
 * the same contract the API Worker serves, through a client derived from it.
 * `--json` prints a command's result exactly as the API encodes it, for
 * scripts and agents.
 *
 * Told nothing, it goes to the hosted service (`Dh.hostedApiUrl`). `dh
 * login` signs in to it (or to another API, `--api-url`) through the
 * browser and makes it current: plain commands then act on the environment
 * login selected. `--local` goes to a dev stack on this machine (`bun run
 * dev`, sign-in off) for one command, and `dh use local` until `dh use
 * <environment>`. `Target.ts` has the whole order in which flags,
 * environment variables and what is remembered decide.
 *
 * A command that changes something says, on stderr, which environment and
 * API it acted on, so stdout stays exactly the result.
 *
 * `dh send` and `dh tail` are the loop of trying it out: send a webhook to
 * the environment, and watch it arrive and be delivered. `dh trigger`
 * sends a provider's real-looking event, signed with the source's own
 * secret.
 *
 * This module only puts the program together: the root command and what it
 * gives every command are in `Dh.ts`, each command in `commands/`, what a
 * failure says in `Failures.ts`, and how Ctrl-C ends one in `Stopping.ts`.
 *
 * It runs on Bun and on Node (22.18 or later, which loads a `.ts` config
 * file by stripping its types), and this module alone says which: it gives
 * the program the runtime's own services (files, standard input, the
 * terminal, child processes) and its WebSocket, which on both sends
 * headers. Nothing else in `dh` names either runtime: the rest uses
 * Effect's platform services or `node:` modules, which Bun runs too.
 * `test/Node.test.ts` runs `dh` on Node, and `test/Package.test.ts` the
 * package npm would install (`scripts/BuildPackage.ts`).
 *
 * Before the command, a release says on stderr when a newer one is on npm,
 * at most once a day (`UpdateCheck.ts`), except before `dh demo`, which
 * touches nothing outside its temporary directory (`Demo.ts`), and before
 * browsing a provider's events, which is offline (`Trigger.browsing`).
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import * as BunSocket from "@effect/platform-bun/BunSocket";
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import { Effect, Layer } from "effect";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";
import {
  dev,
  events,
  example,
  inspect,
  replay,
  scenario,
  fixtures,
} from "./commands/Development.ts";
import { invitations, usage, billing } from "./commands/Account.ts";
import { demo } from "./commands/Demo.ts";
import { views } from "./commands/Views.ts";
import { timeline, attempt } from "./commands/Timeline.ts";
import { activity } from "./commands/Activity.ts";
import { alerts } from "./commands/Alerts.ts";
import { providers, connect } from "./commands/Connections.ts";
import { mcp } from "./commands/Mcp.ts";
import { deliveries } from "./commands/Deliveries.ts";
import { issues } from "./commands/Issues.ts";
import { environments } from "./commands/Environments.ts";
import { keys } from "./commands/Keys.ts";
import { listen } from "./commands/Listen.ts";
import { listener } from "./commands/Listener.ts";
import { login } from "./commands/Login.ts";
import { logout } from "./commands/Logout.ts";
import { requests } from "./commands/Requests.ts";
import { inbox } from "./commands/Inbox.ts";
import { apply, routing } from "./commands/Routing.ts";
import { secrets } from "./commands/Secrets.ts";
import { send } from "./commands/Send.ts";
import { tail } from "./commands/Tail.ts";
import { trigger } from "./commands/Trigger.ts";
import { use } from "./commands/Use.ts";
import { verify } from "./commands/Verify.ts";
import { whoami } from "./commands/Whoami.ts";
import { workspaces } from "./commands/Workspaces.ts";
import { dh } from "./Dh.ts";
import * as Demo from "./Demo.ts";
import * as Failures from "./Failures.ts";
import * as Stopping from "./Stopping.ts";
import * as Trigger from "./Trigger.ts";
import * as UpdateCheck from "./UpdateCheck.ts";
import * as Version from "./Version.ts";

/** The runtime `dh` is running on: Bun's services on Bun, Node's on Node. */
const platform =
  typeof process.versions.bun === "string"
    ? {
        layer: Layer.merge(
          BunServices.layer,
          BunSocket.layerWebSocketConstructor,
        ),
        runMain: BunRuntime.runMain,
      }
    : {
        layer: Layer.merge(
          NodeServices.layer,
          NodeSocket.layerWebSocketConstructor,
        ),
        runMain: NodeRuntime.runMain,
      };

/** The update check beside the command, but not beside `dh demo`, which
 * keeps to its own temporary directory and loopback, nor beside browsing
 * a provider's bundled events (`dh trigger --as github`), which is offline. */
const offline = (argv: ReadonlyArray<string>) => {
  const at = Demo.commandAt(argv);
  return (
    argv[at] === "demo" ||
    (argv[at] === "trigger" && Trigger.browsing(argv.slice(at + 1)))
  );
};
const checkingUpdates = <A, E, R>(command: Effect.Effect<A, E, R>) =>
  offline(process.argv.slice(2)) ? command : UpdateCheck.alongside(command);

dh.pipe(
  Command.withSubcommands([
    demo,
    send,
    trigger,
    dev,
    events,
    example,
    inspect,
    replay,
    scenario,
    fixtures,
    providers,
    connect,
    mcp,
    verify,
    tail,
    requests,
    deliveries,
    issues,
    activity,
    apply,
    routing,
    inbox,
    login,
    use,
    logout,
    whoami,
    workspaces,
    environments,
    keys,
    secrets,
    alerts,
    listen,
    listener,
    invitations,
    usage,
    billing,
    views,
    timeline,
    attempt,
  ]),
  Command.run({ version: Version.version }),
  Failures.handled,
  checkingUpdates,
  Effect.provide(FetchHttpClient.layer),
  Effect.provide(platform.layer),
  platform.runMain({ teardown: Stopping.teardown }),
);
