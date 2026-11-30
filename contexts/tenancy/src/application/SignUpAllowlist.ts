/**
 * The control plane's use cases for who may sign up: list the allowed
 * addresses, allow one, and take one back. The deployment's own list is
 * shown beside the ones operators added, and cannot be changed here.
 *
 * Taking an address back stops it signing up. It does nothing to an
 * account already made with it: to stop that person, disable the account.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import * as AllowedAddress from "../domain/AllowedAddress.ts";
import { normalizeAddress, type Operator } from "../domain/Operator.ts";
import type { SignupPolicy } from "../domain/SignupPolicy.ts";
import {
  ActionName,
  type Reason,
  type Target,
} from "../domain/OperatorAction.ts";
import { OperatorLog } from "./OperatorLog.ts";
import { SignUpAllowlistRepository } from "./SignUpAllowlistRepository.ts";

/** No operator added this address, so there is nothing to take back. */
export class AllowedAddressNotFound extends Schema.TaggedError<AllowedAddressNotFound>()(
  "AllowedAddressNotFound",
  { email: Schema.String, message: Schema.String },
) {}

export const allow = ActionName.make("sign-up.allow");
export const disallow = ActionName.make("sign-up.disallow");

const target = (email: string): Target => ({
  kind: "sign-up-address",
  id: email,
});

export class SignUpAllowlist extends Context.Service<
  SignUpAllowlist,
  {
    /** Every allowed address, as `AllowedAddress.merge` orders them. */
    readonly list: (
      operator: Operator,
    ) => Effect.Effect<
      ReadonlyArray<AllowedAddress.AllowedAddress>,
      PersistenceError
    >;

    /** Allows an address to sign up. Allowing it twice changes nothing. */
    readonly allow: (
      operator: Operator,
      input: {
        readonly email: AllowedAddress.EmailAddress;
        readonly reason?: Reason | undefined;
      },
    ) => Effect.Effect<AllowedAddress.AllowedAddress, PersistenceError>;

    /** Takes back an address an operator allowed. */
    readonly disallow: (
      operator: Operator,
      input: {
        readonly email: AllowedAddress.EmailAddress;
        readonly reason?: Reason | undefined;
      },
    ) => Effect.Effect<void, AllowedAddressNotFound | PersistenceError>;
  }
>()("@durablehooks/tenancy/application/SignUpAllowlist") {
  /** The use cases, beside the deployment's own list (`SignupPolicy`). */
  static readonly layer = (configured: SignupPolicy) =>
    Layer.effect(
      SignUpAllowlist,
      Effect.gen(function* () {
        const repository = yield* SignUpAllowlistRepository;
        const log = yield* OperatorLog;
        const listed = configured.allowed;

        const list = Effect.fn("SignUpAllowlist.list")(function* (
          operator: Operator,
        ) {
          yield* Effect.annotateCurrentSpan(
            "durablehooks.operator.user",
            operator.userId,
          );
          return AllowedAddress.merge(listed, yield* repository.list());
        });

        const allowAddress = Effect.fn("SignUpAllowlist.allow")(function* (
          operator: Operator,
          input: {
            readonly email: AllowedAddress.EmailAddress;
            readonly reason?: Reason | undefined;
          },
        ) {
          const email = normalizeAddress(input.email);
          return yield* log.record(
            {
              operator,
              action: allow,
              target: target(email),
              reason: input.reason,
            },
            Effect.gen(function* () {
              yield* repository.add({
                email,
                at: yield* DateTime.now,
                by: operator,
              });
              const stored = yield* repository.find(email);
              return new AllowedAddress.AllowedAddress({
                email,
                configured: listed.has(email),
                added: Option.match(stored, {
                  onNone: () => null,
                  onSome: (entry) => ({ at: entry.at, by: entry.by }),
                }),
              });
            }),
          );
        });

        const disallowAddress = Effect.fn("SignUpAllowlist.disallow")(
          function* (
            operator: Operator,
            input: {
              readonly email: AllowedAddress.EmailAddress;
              readonly reason?: Reason | undefined;
            },
          ) {
            const email = normalizeAddress(input.email);
            yield* log.record(
              {
                operator,
                action: disallow,
                target: target(email),
                reason: input.reason,
              },
              Effect.gen(function* () {
                if (!(yield* repository.remove(email))) {
                  return yield* new AllowedAddressNotFound({
                    email,
                    message: listed.has(email)
                      ? "This address is on the deployment's list, which only a deploy can change."
                      : "No operator allowed this address.",
                  });
                }
              }),
            );
          },
        );

        return SignUpAllowlist.of({
          list,
          allow: allowAddress,
          disallow: disallowAddress,
        });
      }),
    );
}
