/**
 * How `dh listener` shows who is listening to an environment through the
 * relay, for a person. `--json` prints the API's own encoding instead. The
 * machine's name is its own choice, so it is printed without its control
 * characters (`Printable.ts`).
 */
import type { Presence } from "@durablehooks/api/Presence";
import type { Principal } from "@durablehooks/tenancy/domain/Principal";
import { DateTime } from "effect";
import { printable } from "./Printable.ts";

const who = (principal: Principal): string => {
  switch (principal._tag) {
    case "Anyone":
      return "anyone (sign-in is off)";
    case "SignedInUser":
      return `user ${principal.userId}`;
    case "KeyHolder":
      return `API key ${principal.keyId}`;
  }
};

export const presence = (found: Presence): string => {
  const listening = found.listening;
  if (listening === null) {
    return "Nobody is listening to this environment. Start `dh listen` to receive its deliveries here.";
  }
  return [
    `${printable(listening.machine)} is listening${
      listening.online
        ? ", online."
        : `, but has not been heard from since ${DateTime.formatIso(listening.heardAt)}.`
    }`,
    "",
    `  listener   ${listening.listener}`,
    `  as         ${who(listening.principal)}`,
    `  connected  ${DateTime.formatIso(listening.connectedAt)}`,
    `  heard      ${DateTime.formatIso(listening.heardAt)}`,
  ].join("\n");
};
