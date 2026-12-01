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
      return "anyone (sign-in off)";
    case "SignedInUser":
      return `user ${principal.userId}`;
    case "KeyHolder":
      return `API key ${principal.keyId}`;
  }
};

export const presence = (found: Presence): string => {
  const listening = found.listening;
  if (listening === null) {
    return "No machine is listening. Start one: dh listen";
  }
  return [
    `${printable(listening.machine)}  ${listening.online ? "online" : "offline"}`,
    `  listener   ${listening.listener}`,
    `  as         ${who(listening.principal)}`,
    `  connected  ${DateTime.formatIso(listening.connectedAt)}`,
    `  heard      ${DateTime.formatIso(listening.heardAt)}`,
  ].join("\n");
};
