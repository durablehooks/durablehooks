/**
 * The deployment's own sign-up list. Sign-up is closed: only an address
 * that something allows can create an account, and this list is one of
 * those things (`SignInPolicy` has the others). The list is deployment
 * configuration, addresses separated by commas, so no address is ever
 * written in this repository. It is optional: with none given, it allows
 * nobody.
 *
 * An address is compared without case and without surrounding space,
 * because that is how people type both the list and the form. An entry
 * that is not shaped like an address fails to decode rather than being
 * skipped: a typo in the list should stop the deploy, not quietly lock
 * someone out.
 */
import { Schema, SchemaTransformation } from "effect";

const normalise = (address: string): string => address.trim().toLowerCase();

/** One address on the list, as it is compared: lower case, trimmed. */
const Address = Schema.String.check(
  Schema.isPattern(/^[^\s@,]+@[^\s@,]+$/, {
    message: "Expected an email address",
  }),
  Schema.isLowercased(),
);

export class SignupPolicy extends Schema.Class<SignupPolicy>(
  "@durablehooks/tenancy/SignupPolicy",
)({
  allowed: Schema.ReadonlySet(Address),
}) {
  /** Nobody may sign up: what an absent allowlist means. */
  static readonly closed = new SignupPolicy({ allowed: new Set() });

  /** Whether the person signing up with this address may. */
  allows(email: string): boolean {
    return this.allowed.has(normalise(email));
  }
}

/**
 * The policy from the allowlist as configuration writes it:
 * `a@example.com, B@example.com`. Empty entries, such as a trailing comma,
 * are ignored.
 */
export const SignupAllowlist = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Array(Address),
    SchemaTransformation.transform<ReadonlyArray<string>, string>({
      decode: (text) =>
        text
          .split(",")
          .map(normalise)
          .filter((address) => address !== ""),
      encode: (addresses) => addresses.join(","),
    }),
  ),
  Schema.decodeTo(
    SignupPolicy,
    SchemaTransformation.transform<
      { readonly allowed: ReadonlySet<string> },
      ReadonlyArray<string>
    >({
      decode: (addresses) => ({ allowed: new Set(addresses) }),
      encode: (policy) => [...policy.allowed],
    }),
  ),
);
