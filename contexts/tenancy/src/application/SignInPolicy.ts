/**
 * What the sign-in system asks before it makes an account or a session:
 * may this address sign up, and may this account be signed in.
 *
 * An address may sign up if it is on the deployment's list
 * (`DURABLEHOOKS_SIGNUP_ALLOWLIST`) or an operator added it. The list is
 * asked first, so the first person gets in without the database. An
 * account may be signed in unless an operator disabled it.
 *
 * Neither question has an operator behind it: they are asked on behalf of
 * whoever is signing up or in. A failure to read is a `PersistenceError`,
 * which the sign-in system must report as unavailable, never as yes.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, Effect, Layer, Option } from "effect";
import { normalizeAddress } from "../domain/Operator.ts";
import type { UserId } from "../domain/UserId.ts";
import { parseAddresses } from "./Operators.ts";
import { PeopleRepository } from "./PeopleRepository.ts";
import { SignUpAllowlistRepository } from "./SignUpAllowlistRepository.ts";

export class SignInPolicy extends Context.Service<
  SignInPolicy,
  {
    /** Whether an account may be created for this address. */
    readonly mayCreateAccount: (
      email: string,
    ) => Effect.Effect<boolean, PersistenceError>;

    /** Whether this account may be given a new session. */
    readonly mayStartSession: (
      userId: UserId,
    ) => Effect.Effect<boolean, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/SignInPolicy") {
  /** The policy, with the deployment's list separated by commas. */
  static readonly layer = (configured: string) =>
    Layer.effect(
      SignInPolicy,
      Effect.gen(function* () {
        const allowlist = yield* SignUpAllowlistRepository;
        const people = yield* PeopleRepository;
        const listed = parseAddresses(configured);

        const mayCreateAccount = Effect.fn("SignInPolicy.mayCreateAccount")(
          function* (email: string) {
            const address = normalizeAddress(email);
            if (listed.has(address)) {
              return true;
            }
            return Option.isSome(yield* allowlist.find(address));
          },
        );

        const mayStartSession = Effect.fn("SignInPolicy.mayStartSession")(
          function* (userId: UserId) {
            return !(yield* people.isDisabled(userId));
          },
        );

        return SignInPolicy.of({ mayCreateAccount, mayStartSession });
      }),
    );
}
