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
