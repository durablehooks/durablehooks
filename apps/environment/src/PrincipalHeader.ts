/**
 * How the API Worker tells the environment object who it let onto the
 * relay: a header it sets on the upgrade it passes on, holding the
 * principal it resolved. It replaces any header of that name the caller
 * sent, and only our own Workers reach the object, so the object trusts it.
 *
 * It is a contract between two of our Workers, not part of the API `dh`
 * speaks, so it lives with the object, which the API Worker imports to
 * bind to it.
 */
import { Principal } from "@durablehooks/tenancy/domain/Principal";
import { Schema } from "effect";

/** The header's name. */
export const principalHeader = "x-durablehooks-principal";

/** The principal, as the text of `principalHeader`. */
export const PrincipalHeader = Schema.fromJsonString(
  Schema.toCodecJson(Principal),
);
