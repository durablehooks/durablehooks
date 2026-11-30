/**
 * The operators' list as whoever runs the service sets it: addresses
 * separated by commas, `a@example.com, B@example.com`. The bootstrap stack
 * decodes what it is given with this before it writes the secret the
 * Workers read.
 *
 * It is read as the Workers read it (`splitAddresses`), and held to more.
 * The Workers take any list: an empty one makes nobody an operator, and an
 * entry that is not an address matches nobody. Either is right for a list
 * being read, and a mistake in a list being set, which would quietly lock
 * an operator out of the control plane. So here every entry must be an
 * address, and there must be at least one. An address given twice is kept
 * once.
 *
 * Decoded, it is the addresses as they are compared; encoded again, the
 * text the secret holds, in that form.
 */
import { Schema, SchemaTransformation } from "effect";
import { EmailAddress } from "./AllowedAddress.ts";
import { splitAddresses } from "./Operator.ts";

export const OperatorListValue = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Array(EmailAddress).check(
      Schema.isMinLength(1, { message: "Expected at least one address" }),
    ),
    SchemaTransformation.transform<ReadonlyArray<string>, string>({
      decode: (text) => [...new Set(splitAddresses(text))],
      encode: (addresses) => addresses.join(","),
    }),
  ),
);
export type OperatorListValue = typeof OperatorListValue.Type;
