/**
 * Which machine an environment is linked from, and whether it is online:
 * what the environment menu groups environments by and says beside each
 * (docs/relay.md, section 5).
 *
 * Two sources say it, and they say different things. The directory
 * (`environment.machine`) remembers the last machine that ran `dh listen`
 * against an environment, and never forgets it: that makes the
 * environment "linked", and says nothing about now. Presence, asked of the
 * environment's object, says who is listening now and whether it is
 * online. Presence wins where it has someone: it is newer, and it is all
 * there is with sign-in off, where there is no directory. Where it has
 * nobody, or has not answered, the directory's machine is shown, never as
 * online.
 */
import type { Presence } from "@durablehooks/api/Presence";
import type { Environment } from "@durablehooks/tenancy/domain/Environment";
import type { DateTime } from "effect";
import * as Format from "#lib/format";

/** The machine an environment is linked from, as the menu says it. */
export interface Link {
  readonly machine: string;
  /** A machine is listening now, and was heard from lately. */
  readonly online: boolean;
  /** When it last connected. */
  readonly connectedAt: DateTime.Utc;
}

/**
 * The link of an environment, from what the directory remembers and what
 * presence said (`undefined` while it has not answered, or was not asked),
 * or `undefined` for one no machine has linked: a hosted one.
 */
export const linkOf = (
  machine: Environment["machine"],
  presence: Presence | undefined,
): Link | undefined => {
  const listening = presence?.listening;
  if (listening !== undefined && listening !== null) {
    return {
      machine: listening.machine,
      online: listening.online,
      connectedAt: listening.connectedAt,
    };
  }
  return machine === null
    ? undefined
    : {
        machine: machine.name,
        online: false,
        connectedAt: machine.connectedAt,
      };
};

/**
 * What is said of a link beside its machine's name: that it is online, or
 * when it last connected, so a machine that is not there never looks as if
 * it were.
 */
export const linkText = (now: DateTime.Utc, link: Link): string =>
  link.online
    ? "online"
    : `last connected ${Format.ago(now, link.connectedAt)}`;

/**
 * The environments whose presence is worth asking: the one shown, always,
 * and while the menu is open, every other one the directory says is linked.
 * Asking wakes an environment's object, so a hosted one is never asked.
 */
export const asked = (
  shown: string,
  environments: ReadonlyArray<Environment>,
  menuOpen: boolean,
): ReadonlyArray<string> => [
  shown,
  ...(menuOpen
    ? environments
        .filter(
          (environment) =>
            environment.id !== shown && environment.machine !== null,
        )
        .map((environment) => environment.id)
    : []),
];
