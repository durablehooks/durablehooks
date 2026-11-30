/**
 * An operator: a person who runs the hosted service, signed in to its
 * control plane. Operators see across tenants, so who is one is decided by
 * deployment configuration alone (`Operators`), never by anything stored.
 *
 * An operator is an ordinary account whose address is on that list. The
 * address is kept as the sign-in system holds it, compared without regard
 * to case.
 */
import { Schema } from "effect";
import { UserId } from "./UserId.ts";

export class Operator extends Schema.Class<Operator>(
  "@durablehooks/tenancy/Operator",
)({
  userId: UserId,
  email: Schema.String,
}) {}

/** An address as the list of operators compares it. */
export const normalizeAddress = (address: string): string =>
  address.trim().toLowerCase();

/**
 * The addresses in a list separated by commas, as they are compared, in the
 * list's order. Empty entries, such as a trailing comma, are left out. The
 * one reading of the list: the Workers ask it (`Operators`), and so does
 * whatever sets it (`OperatorListValue`).
 */
export const splitAddresses = (text: string): ReadonlyArray<string> =>
  text
    .split(",")
    .map(normalizeAddress)
    .filter((address) => address !== "");
