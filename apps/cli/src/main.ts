#!/usr/bin/env bun
/**
 * `dh`, the Durablehooks command line.
 *
 * It is a client of the management API and nothing more: every command calls
 * the same contract the API Worker serves, through a client derived from it.
 * `--json` prints a command's result exactly as the API encodes it, for
 * scripts and agents.
 *
 * Before `dh login` it talks to the local stack, which runs with sign-in off.
 * `dh login` signs in to a hosted API through the browser and makes it
 * current: plain commands then act on the environment login selected, until
 * `dh use local` or `dh logout`. `--local` goes to the local stack for one
 * command. `Target.ts` has the whole order in which flags, environment
 * variables and what is remembered decide.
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
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect } from "effect";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";
import { activity } from "./commands/Activity.ts";
import { alerts } from "./commands/Alerts.ts";
import { deliveries } from "./commands/Deliveries.ts";
import { issues } from "./commands/Issues.ts";
import { environments } from "./commands/Environments.ts";
import { keys } from "./commands/Keys.ts";
import { listen } from "./commands/Listen.ts";
import { listener } from "./commands/Listener.ts";
import { login } from "./commands/Login.ts";
import { logout } from "./commands/Logout.ts";
import { requests } from "./commands/Requests.ts";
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
import * as Failures from "./Failures.ts";
import * as Stopping from "./Stopping.ts";

dh.pipe(
  Command.withSubcommands([
    send,
    trigger,
    verify,
    tail,
    requests,
    deliveries,
    issues,
    activity,
    apply,
    routing,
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
  ]),
  Command.run({ version: "0.0.0" }),
  Failures.handled,
  Effect.provide(FetchHttpClient.layer),
  Effect.provide(BunServices.layer),
  BunRuntime.runMain({ teardown: Stopping.teardown }),
);
