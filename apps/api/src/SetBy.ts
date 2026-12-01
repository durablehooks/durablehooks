/**
 * Who set a secret, as the environment keeps it beside the secret: a short
 * label of the caller, which a person reads in `dh secrets list` and the
 * dashboard. A person by their account's identifier, a program by its API
 * key's, and with sign-in off, `anyone`. A label only: nothing checks it.
 */
import type { Principal } from "@durablehooks/tenancy/domain/Principal";

export const setBy = (principal: Principal): string => {
  switch (principal._tag) {
    case "Anyone":
      return "anyone";
    case "SignedInUser":
      return principal.userId;
    case "KeyHolder":
      return principal.keyId;
  }
};
