/**
 * What the sign-in system asks before it makes an account or a session:
 * may this address sign up, and may this account be signed in.
 *
 * An address may sign up if the deployment's sign-up list allows it
 * (`SignupPolicy`, from `DURABLEHOOKS_SIGNUP_ALLOWLIST`, which may be
 * empty), an operator added it, a member invited it to a workspace and the
 * invitation is still pending (`InvitedAddresses`, only on a deployment
 * that sends mail), or it is an operator's own (`Operators`). The last is
 * how the first operator gets in: their address is on the operators' list,
 * so they need no other list and nobody to add them. An invitation is how
 * a teammate gets in: once it is accepted, declined, revoked or past its
 * time, it lets nobody else sign up.
 *
 * On a deployment whose sign-up is open (`SignUpOpen`, off unless the
 * deployment says so), an address none of those let in may sign up too,
 * and its admission is `open`. Every other question is still asked first,
 * so a sign-up is announced with the reason that let it in, and a store
 * that cannot answer is still an error rather than a yes. Open sign-up
 * makes nobody an operator, and changes nothing about who may be signed
 * in.
 *
 * The configured list is asked first, since it costs nothing, then the
 * database (the operators' additions, then invitations), then the
 * operators' list. So a list of operators that cannot be
 * read keeps out only addresses nothing else allows. An account may be
 * signed in unless an operator disabled it.
 *
 * `admission` is the first question asked another way: not whether, but
 * why (`SignUpAdmission`), so the sign-up can be announced with it.
 * `mayCreateAccount` is whether it has an answer.
 *
 * Neither question has an operator behind it: they are asked on behalf of
 * whoever is signing up or in. A failure to read the database or the
 * operators' list is a `PersistenceError`, which the sign-in system must
 * report as unavailable, never as yes.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option } from "effect";
import { normalizeAddress } from "../domain/Operator.ts";
import type { SignUpAdmission } from "../domain/SignUpAdmission.ts";
import type { SignupPolicy } from "../domain/SignupPolicy.ts";
import type { UserId } from "../domain/UserId.ts";
import { InvitedAddresses } from "./InvitedAddresses.ts";
import { Operators } from "./Operators.ts";
import { PeopleRepository } from "./PeopleRepository.ts";
import { SignUpAllowlistRepository } from "./SignUpAllowlistRepository.ts";

export class SignInPolicy extends Context.Service<
  SignInPolicy,
  {
    /**
     * Why an account may be created for this address, or `None` if it may
     * not be.
     */
    readonly admission: (
      email: string,
    ) => Effect.Effect<Option.Option<SignUpAdmission>, PersistenceError>;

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
  /**
   * The policy, with the deployment's own sign-up list, and whether its
   * sign-up is open to anyone.
   */
  static readonly layer = (
    configured: SignupPolicy,
    signUp: { readonly open: boolean },
  ) =>
    Layer.effect(
      SignInPolicy,
      Effect.gen(function* () {
        const allowlist = yield* SignUpAllowlistRepository;
        const people = yield* PeopleRepository;
        const operators = yield* Operators;
        const invited = yield* InvitedAddresses;
        const admission = Effect.fn("SignInPolicy.admission")(function* (
          email: string,
        ): Effect.fn.Return<Option.Option<SignUpAdmission>, PersistenceError> {
          if (configured.allows(email)) {
            return Option.some("listed");
          }
          const address = normalizeAddress(email);
          if (Option.isSome(yield* allowlist.find(address))) {
            return Option.some("added");
          }
          if (yield* invited.isInvited(address, yield* DateTime.now)) {
            return Option.some("invited");
          }
          if (yield* operators.isOperator(email)) {
            return Option.some("operator");
          }
          return signUp.open ? Option.some("open") : Option.none();
        });

        const mayCreateAccount = Effect.fn("SignInPolicy.mayCreateAccount")(
          function* (email: string) {
            return Option.isSome(yield* admission(email));
          },
        );

        const mayStartSession = Effect.fn("SignInPolicy.mayStartSession")(
          function* (userId: UserId) {
            return !(yield* people.isDisabled(userId));
          },
        );

        return SignInPolicy.of({
          admission,
          mayCreateAccount,
          mayStartSession,
        });
      }),
    );
}
