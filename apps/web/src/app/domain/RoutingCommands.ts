/**
 * What the dashboard prints about changing routing, which it never changes
 * itself: routing is the config file's, applied with `dh apply`. The
 * command acts on the environment shown, with the flags
 * `SignatureCommands.targetFlags` gives every command; the line is the
 * one to add to the file, whole, so nothing has to be filled in by hand
 * where the routing already says it.
 *
 * Pure, so every line is a row in a table of tests.
 */
import { type Target, targetFlags } from "./SignatureCommands.ts";

/** Applies the config file to the environment shown. */
export const apply = (target: Target): string =>
  `dh apply${targetFlags(target)}`;

/**
 * The entry to add to the config file's `connections` so a source that
 * routing does not name is sent somewhere, indented as the file's entries
 * are: to the one destination routing has; to one of several, named as
 * the choices (`"<app | billing>"`), as `verifySnippet` names presets; or,
 * with none yet, to a destination to be added beside it.
 */
export const connectSnippet = (
  source: string,
  destinations: ReadonlyArray<string>,
): string => {
  const destination =
    destinations.length === 1
      ? JSON.stringify(destinations[0])
      : destinations.length === 0
        ? '"<destination>"'
        : `"<${[...destinations].sort().join(" | ")}>"`;
  return `    { source: ${JSON.stringify(source)}, destination: ${destination} },`;
};
