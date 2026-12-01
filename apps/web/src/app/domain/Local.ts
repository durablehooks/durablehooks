/**
 * A person's local environment: the one of their own, in each workspace,
 * that they develop against with `dh listen` (docs/definition.md, "Local
 * environment"). What the menu and the bar say of it, and what the
 * Overview shows a person who has not connected a machine yet: the steps,
 * each with the exact command, written for this environment and this
 * stack, so nothing has to be filled in by hand.
 *
 * Pure, so every case is a row in a table. Three things decide it:
 *
 * - Whose it is (`whose`): the directory's `localTo`, against who is
 *   looking. With sign-in off there are no people, and the stack's one
 *   environment is the local one.
 * - How its machine stands (`connectionOf`): online, connected before and
 *   not now, never, or not known yet. Presence says who is listening now;
 *   the directory remembers the last machine (`Linked.ts`).
 * - What its routing sends through a machine: a destination
 *   `via: "listen"`. Until one does, `dh listen` has nothing to send, so
 *   a machine is called for only while routing names one, or has no
 *   connections yet (a first-time reader, who is shown the steps). Routing
 *   that sends everything straight to its destinations needs no machine,
 *   and the Overview says nothing of one.
 *
 * Every command printed here is one `dh` runs today, with flags it takes
 * where they are written (`apps/cli`): `dh login --api-url`, `dh use`,
 * `dh apply`, `dh listen`, and `--local` (with `-e` for an environment
 * other than the stack's own) where sign-in is off. The config shown is a
 * plain default export, which `dh apply` loads as it is, with no import a
 * project would have to install first.
 */
import type { Presence } from "@durablehooks/api/Presence";
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import type { Environment } from "@durablehooks/tenancy/domain/Environment";
import type { Member } from "@durablehooks/tenancy/domain/Member";
import type { DateTime } from "effect";
import * as Format from "#lib/format";
import * as Linked from "./Linked.ts";

// Whose it is.

/**
 * Whose an environment is, to the person looking: their own local one, a
 * local one of another member's, or one the workspace shares.
 */
export type Whose = "mine" | "member" | "shared";

export const whose = (
  environment: Pick<Environment, "localTo">,
  /** Who is looking; `undefined` with sign-in off, where all is local. */
  viewer: string | undefined,
): Whose =>
  environment.localTo === null
    ? "shared"
    : environment.localTo === viewer
      ? "mine"
      : "member";

/** What a local environment is called in the menu: the name it is made with. */
export const localLabel = "local";

/** The person's own local environment among a workspace's, if made. */
export const mineAmong = (
  environments: ReadonlyArray<Environment>,
  viewer: string,
): Environment | undefined =>
  environments.find((environment) => environment.localTo === viewer);

/**
 * What another member's local environment is called after its own name:
 * the member's name, never their address. While the members are not read,
 * or for one who has left, it says only that it is someone else's.
 */
export const ownerName = (
  environment: Pick<Environment, "localTo">,
  members: ReadonlyArray<Pick<Member, "userId" | "name">> | undefined,
): string => {
  const member = members?.find((each) => each.userId === environment.localTo);
  const name = member?.name.trim() ?? "";
  return name === "" ? "another member" : name;
};

// How its machine stands.

/**
 * How the machine of a local environment stands:
 *
 * - `Unknown`: presence has not answered, and the directory knows of no
 *   machine: nothing is said yet rather than "not connected".
 * - `Online`: a machine is listening now, and was heard from lately.
 * - `Offline`: a machine was connected before, and is not now.
 * - `Never`: no machine has ever listened to it.
 */
export type Connection =
  | { readonly _tag: "Unknown" }
  | {
      readonly _tag: "Online";
      readonly machine: string;
      readonly connectedAt: DateTime.Utc;
    }
  | {
      readonly _tag: "Offline";
      readonly machine: string;
      readonly connectedAt: DateTime.Utc;
    }
  | { readonly _tag: "Never" };

export const connectionOf = (
  machine: Environment["machine"],
  /** `undefined` while presence has not answered, or could not. */
  presence: Presence | undefined,
): Connection => {
  const link = Linked.linkOf(machine, presence);
  if (link !== undefined) {
    return {
      _tag: link.online ? "Online" : "Offline",
      machine: link.machine,
      connectedAt: link.connectedAt,
    };
  }
  return presence === undefined ? { _tag: "Unknown" } : { _tag: "Never" };
};

/**
 * What is said of a local environment's machine, beside its name: no more
 * than is known. A machine that went silent without closing is online
 * until presence is next read; offline says when it last connected, not
 * when it left, which nothing records.
 */
export const connectionText = (
  now: DateTime.Utc,
  connection: Connection,
): string => {
  switch (connection._tag) {
    case "Unknown":
      return "";
    case "Never":
      return "not connected";
    case "Online":
    case "Offline":
      return Linked.linkText(now, {
        machine: connection.machine,
        online: connection._tag === "Online",
        connectedAt: connection.connectedAt,
      });
  }
};

// What the Overview shows.

/**
 * What the Overview of a local environment shows above, or instead of, its
 * ordinary content:
 *
 * - `None`: a machine is listening (or presence has not said yet); or
 *   routing sends nothing through one (`callsForMachine`), so there is
 *   nothing for one to do, connected before or not; or the environment is
 *   another member's, whose machine is theirs to connect.
 * - `Reconnect`: a machine was connected before and is not now, and
 *   routing calls for one: when, and the one command that brings it back.
 * - `Setup`: no machine ever has: the steps, in order. Alone on the screen
 *   (`alone`) while nothing has been received either, since an empty
 *   chart and empty lists say nothing a first-time reader needs.
 */
export type Panel =
  | { readonly _tag: "None" }
  | { readonly _tag: "Reconnect" }
  | { readonly _tag: "Setup"; readonly alone: boolean };

export const panelOf = (input: {
  readonly whose: Whose;
  readonly connection: Connection;
  /** Anything received, delivered, failed or waiting, ever. */
  readonly received: boolean;
  /** The routing in force; `undefined` while it is read, or could not be. */
  readonly routing: AppliedRouting | undefined;
}): Panel => {
  if (input.whose !== "mine" || !callsForMachine(input.routing)) {
    return { _tag: "None" };
  }
  switch (input.connection._tag) {
    case "Unknown":
    case "Online":
      return { _tag: "None" };
    case "Offline":
      return { _tag: "Reconnect" };
    case "Never":
      return { _tag: "Setup", alone: !input.received };
  }
};

// The steps.

/** The source the example names, and the app it is sent to. */
export const exampleSource = "stripe";
export const exampleApp = "http://localhost:3000/webhooks";

/** The destinations routing sends through a machine, by name. */
export const listening = (routing: AppliedRouting): ReadonlyArray<string> =>
  Object.entries(routing.definition.destinations).flatMap(
    ([name, destination]) => (destination.via === "listen" ? [name] : []),
  );

/**
 * Whether routing calls for a machine: it names a destination
 * `via: "listen"`, or it connects nothing yet, so a first-time reader is
 * shown how. Routing that sends every connection straight to its
 * destination does not. Until routing is read, it is taken to, as before
 * routing was asked.
 */
export const callsForMachine = (routing: AppliedRouting | undefined): boolean =>
  routing === undefined ||
  routing.definition.connections.length === 0 ||
  listening(routing).length > 0;

/** The sources whose webhooks go to one of `destinations`. */
export const sourcesTo = (
  routing: AppliedRouting,
  destinations: ReadonlyArray<string>,
): ReadonlyArray<string> => [
  ...new Set(
    routing.definition.connections
      .filter((connection) => destinations.includes(connection.destination))
      .map((connection) => connection.source),
  ),
];

/** The smallest config file that sends a source through the machine. */
export const exampleConfig = [
  "export default {",
  "  destinations: {",
  `    app: { url: "${exampleApp}", via: "listen" },`,
  "  },",
  `  connections: [{ source: "${exampleSource}", destination: "app" }],`,
  "};",
].join("\n");

/** Where `dh` is pointed: the hosted API by address, or the local stack. */
export interface Stack {
  /** False on a stack with sign-in off: `--local`, and no `dh login`. */
  readonly signIn: boolean;
  /** The API's own address for `dh --api-url`, when the API said it. */
  readonly api: string | null;
}

/**
 * The flags that point a command at this environment on a stack with
 * sign-in off: `--local`, and `-e` for any environment but the stack's
 * own, which `--local` already means.
 */
const localFlags = (environmentId: string): string =>
  environmentId === EnvironmentId.local
    ? " --local"
    : ` --local -e ${environmentId}`;

/** `dh listen`, as this stack needs it. */
export const listenCommand = (stack: Stack, environmentId: string): string =>
  stack.signIn ? "dh listen" : `dh listen${localFlags(environmentId)}`;

/**
 * `dh listen` for a machine that was connected before, which names the
 * environment. The first-run steps point `dh` at it just before (`dh
 * use`), but a person coming back may have pointed it somewhere else
 * since: a plain `dh listen` would then listen to that one, and this
 * environment's deliveries would wait their hour and fail.
 */
export const listenAgainCommand = (
  stack: Stack,
  environmentId: string,
): string =>
  stack.signIn
    ? `dh listen -e ${environmentId}`
    : listenCommand(stack, environmentId);

/** `dh apply`, as this stack needs it. */
export const applyCommand = (stack: Stack, environmentId: string): string =>
  stack.signIn ? "dh apply" : `dh apply${localFlags(environmentId)}`;

/** `dh login`, with the API's address when it is known. */
export const loginCommand = (stack: Stack): string =>
  stack.api === null ? "dh login" : `dh login --api-url ${stack.api}`;

/** One step of connecting a machine. */
export interface Step {
  /** Stable, for a key and a test. */
  readonly id: "login" | "use" | "route" | "listen";
  readonly title: string;
  /** What it does, in a sentence. */
  readonly text: string;
  /** A file to save before the command, with its name. */
  readonly file: { readonly name: string; readonly text: string } | null;
  /** The command, exactly as it is to be typed. */
  readonly command: string;
  /**
   * The dashboard can see it is done: routing that sends through a
   * machine, a machine listening. Signing in and choosing the environment
   * happen on the machine, where the dashboard cannot see.
   */
  readonly done: boolean;
  /** What is true once it is done, said in place of `text`. */
  readonly doneText: string | null;
}

/**
 * The steps that connect a machine to this environment, in order: as few
 * as the stack needs. With sign-in off there is nobody to sign in and one
 * stack to point at, so two remain.
 */
export const steps = (input: {
  readonly stack: Stack;
  readonly environment: { readonly id: string; readonly slug: string };
  /** Where this environment's webhooks are sent, without the source. */
  readonly ingest: string;
  /** `undefined` while it is read. */
  readonly routing: AppliedRouting | undefined;
  readonly online: boolean;
}): ReadonlyArray<Step> => {
  const { stack, environment, ingest, routing, online } = input;
  const through = routing === undefined ? [] : listening(routing);
  const sources =
    routing === undefined || through.length === 0
      ? []
      : sourcesTo(routing, through);
  // Done only when a webhook can reach the machine: a destination through
  // it, and a source connected to that destination. A destination alone
  // receives nothing, so the config stays on screen.
  const routed = sources.length > 0;
  const unconnected = through.length > 0 && !routed;

  const route: Step = {
    id: "route",
    title: "Send a destination through your machine",
    text: unconnected
      ? `Routing has ${through.join(", ")} going through your machine, but no source is connected to it, so nothing would arrive. Add a connection from a source, as below, and apply it. Your provider sends to ${ingest}/${exampleSource}.`
      : `Save this as durablehooks.config.ts with your app's address in place of ${exampleApp}, then apply it. A destination marked via: "listen" is sent by your machine instead of from the cloud, so it can be on localhost. Your provider sends to ${ingest}/${exampleSource}.`,
    file: { name: "durablehooks.config.ts", text: exampleConfig },
    command: applyCommand(stack, environment.id),
    done: routed,
    doneText: routed
      ? `Routing sends ${through.join(", ")} through your machine, from ${sources.map((source) => `${ingest}/${source}`).join(", ")}.`
      : null,
  };
  const listen: Step = {
    id: "listen",
    title: "Start listening",
    text: "Leave it running. Deliveries for your machine wait up to an hour for it, and this page says when it connects.",
    file: null,
    command: listenCommand(stack, environment.id),
    done: online,
    doneText: online ? "A machine is listening." : null,
  };
  if (!stack.signIn) {
    return [route, listen];
  }
  return [
    {
      id: "login",
      title: "Sign dh in",
      text: "It opens this site in your browser to approve the sign-in, and remembers this stack for the commands after it.",
      file: null,
      command: loginCommand(stack),
      done: false,
      doneText: null,
    },
    {
      id: "use",
      title: "Point dh at this environment",
      text: "Commands act on it from now on, until you choose another.",
      file: null,
      command: `dh use ${environment.slug}`,
      done: false,
      doneText: null,
    },
    route,
    listen,
  ];
};

/**
 * What the reconnect panel says: which machine, and when it last
 * connected, never more than that.
 */
export const reconnectText = (
  now: DateTime.Utc,
  connection: Extract<Connection, { readonly _tag: "Offline" }>,
): string =>
  `${connection.machine} last connected ${Format.ago(now, connection.connectedAt)}. Run this there to connect it again.`;
