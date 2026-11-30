/**
 * An address that may sign up. Sign-up is closed to everyone else, and an
 * address is allowed in one of two ways: it is on the list the deployment
 * was given (`DURABLEHOOKS_SIGNUP_ALLOWLIST`, which may be empty), or an
 * operator added it in the control plane, which needs no deploy. An address
 * can be both. An operator's own address needs neither (`SignInPolicy`):
 * that is how the first operator gets in.
 *
 * Only an operator's addition is stored, and only it can be taken back from
 * the control plane. Taking an address back stops it signing up; it does
 * nothing to an account already made with it.
 */
import { Schema } from "effect";
import { Operator } from "./Operator.ts";

/**
 * An address as an operator gives one: something, `@`, something, with no
 * space. At most 128 long, so it can name what an action was done to in the
 * operator log.
 */
export const EmailAddress = Schema.String.check(
  Schema.isPattern(/^[^\s@]+@[^\s@]+$/, {
    message: "Expected an email address",
  }),
  Schema.isMaxLength(128),
);
export type EmailAddress = typeof EmailAddress.Type;

/** An operator's addition, as it is stored. */
export const AddedAddress = Schema.Struct({
  /** Compared without regard to case: kept in lower case. */
  email: Schema.String,
  at: Schema.DateTimeUtc,
  by: Operator,
});
export type AddedAddress = typeof AddedAddress.Type;

/** One allowed address, and where it is allowed from. */
export class AllowedAddress extends Schema.Class<AllowedAddress>(
  "@durablehooks/tenancy/AllowedAddress",
)({
  email: Schema.String,
  /** On the deployment's list, which cannot be changed from here. */
  configured: Schema.Boolean,
  /** When an operator added it, and who. `null` if none did. */
  added: Schema.NullOr(Schema.Struct({ at: Schema.DateTimeUtc, by: Operator })),
}) {}

/**
 * Every allowed address, once each: those operators added, newest first,
 * then those only the deployment's list has, in alphabetical order. An
 * address on both is listed with its addition and marked configured.
 */
export const merge = (
  configured: ReadonlySet<string>,
  added: ReadonlyArray<AddedAddress>,
): ReadonlyArray<AllowedAddress> => {
  const addedEmails = new Set(added.map((entry) => entry.email));
  return [
    ...added.map(
      (entry) =>
        new AllowedAddress({
          email: entry.email,
          configured: configured.has(entry.email),
          added: { at: entry.at, by: entry.by },
        }),
    ),
    ...[...configured]
      .filter((email) => !addedEmails.has(email))
      .sort()
      .map(
        (email) => new AllowedAddress({ email, configured: true, added: null }),
      ),
  ];
};
