/**
 * What the dashboard prints about the config file: the command that
 * applies it to the environment shown, with the flags
 * `SignatureCommands.targetFlags` gives every command, and the lines to add
 * to it for what was connected here and is not in it yet (**Add to
 * config**), written as a config file writes them and as `dh apply` prints
 * them when the file is behind (`apps/cli/src/RoutingAheadFormat.ts`), so
 * nothing has to be filled in by hand.
 *
 * Pure, so every line is a row in a table of tests.
 */
import { type Target, targetFlags } from "./SignatureCommands.ts";

/** Applies the config file to the environment shown. */
export const apply = (target: Target): string =>
  `dh apply${targetFlags(target)}`;

const identifier = /^[A-Za-z_$][\w$]*$/;

/** A destination's name as a key of `destinations`: quoted only if needed. */
const key = (name: string) =>
  identifier.test(name) ? name : JSON.stringify(name);

/** A destination's entry in `destinations`, indented as the file's are. */
export const destinationLine = (
  name: string,
  destination: {
    readonly url: string;
    readonly events?: readonly string[] | undefined;
    readonly timeoutSeconds?: number | undefined;
    readonly retries?: number | undefined;
    readonly via?: "listen" | undefined;
  },
): string =>
  `    ${key(name)}: { url: ${JSON.stringify(destination.url)}${destination.events ? ", events: " + JSON.stringify(destination.events) : ""}${
    destination.timeoutSeconds === undefined
      ? ""
      : `, timeoutSeconds: ${destination.timeoutSeconds}`
  }${
    destination.retries === undefined ? "" : `, retries: ${destination.retries}`
  }${destination.via === "listen" ? `, via: "listen"` : ""} },`;

/** A connection's entry in `connections`, indented as the file's are. */
export const connectionLine = (connection: {
  readonly source: string;
  readonly destination: string;
}): string =>
  `    { source: ${JSON.stringify(connection.source)}, destination: ${JSON.stringify(connection.destination)} },`;

/** The capture URL of the environment shown, as the Webhooks screen offers it. */
export const inbox = (target: Target): string =>
  `dh inbox${targetFlags(target)}`;
