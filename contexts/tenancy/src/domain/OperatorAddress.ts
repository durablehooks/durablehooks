/**
 * One address on the list of operators, as an operator is shown it: the
 * address, the account made with it if there is one, and whether it is the
 * operator looking.
 *
 * The list is the deployment's, kept outside anything the service stores
 * (`OperatorList`), and the place it is kept cannot be read back by whoever
 * runs the service. So the control plane shows it, read-only, as the
 * service reads it now: this is that view. An address with no account yet
 * is still an operator's: whoever signs up with it becomes one.
 */
import { Schema } from "effect";
import { Person } from "./Person.ts";

export class OperatorAddress extends Schema.Class<OperatorAddress>(
  "@durablehooks/tenancy/OperatorAddress",
)({
  /** The address as the list is compared: trimmed, in lower case. */
  email: Schema.String,
  /** The account made with it, if anyone has signed up with it. */
  person: Schema.NullOr(Person),
  /** Whether it is the address of the operator asking. */
  you: Schema.Boolean,
}) {}
