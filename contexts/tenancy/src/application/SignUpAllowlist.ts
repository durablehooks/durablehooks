/**
 * The control plane's use cases for who may sign up: list the allowed
 * addresses, allow one, and take one back. The deployment's own list is
 * shown beside the ones operators added, and cannot be changed here.
 *
 * Taking an address back stops it signing up. It does nothing to an
 * account already made with it: to stop that person, disable the account.
 *
 * **Mail.** On a deployment that sends mail (`InvitationMails` provided),
 * allowing an address an operator had not added yet also mails it that it
 * may now create an account, with one link, to the dashboard's sign-up.
 * The mail is an action of its own in the log (`sign-up.invite`), run
 * inside the allowing: if it cannot be sent, or the address had its three
 * invitation mails this hour, the address is still allowed, the answer
 * says the mail did not go (`mail`), and the log has the mail's action
 * failed beside the allowing succeeded. An operator can have the mail sent
 * again for any allowed address (`sign-up.invite-again`), within the same
 * limit. With no mail, nothing is sent and `mail` is `null`.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { SignUpInvitation } from "../domain/AccountMail.ts";
import * as AllowedAddress from "../domain/AllowedAddress.ts";
import { signUpLink } from "../domain/Invitation.ts";
import { normalizeAddress, type Operator } from "../domain/Operator.ts";
import type { SignupPolicy } from "../domain/SignupPolicy.ts";
import {
  ActionName,
  type Reason,
  type Target,
} from "../domain/OperatorAction.ts";
import { InvitationMails, type InvitedRecently } from "./InvitationMails.ts";
import type { MailNotSent } from "./Mailer.ts";
import { OperatorLog } from "./OperatorLog.ts";
import { SignUpAllowlistRepository } from "./SignUpAllowlistRepository.ts";

/** No operator added this address, so there is nothing to take back. */
export class AllowedAddressNotFound extends Schema.TaggedError<AllowedAddressNotFound>()(
  "AllowedAddressNotFound",
  { email: Schema.String, message: Schema.String },
) {}

/** This deployment sends no mail, so it sends no invitations. */
export class MailOff extends Schema.TaggedError<MailOff>()("MailOff", {
  message: Schema.String,
}) {}

export const allow = ActionName.make("sign-up.allow");
export const disallow = ActionName.make("sign-up.disallow");
/** The mail sent when an address is allowed. */
export const invite = ActionName.make("sign-up.invite");
/** The same mail, sent again by an operator. */
export const inviteAgain = ActionName.make("sign-up.invite-again");

/**
 * What became of the mail an allowed address is sent: `sent`, `held` (the
 * address had its invitations for the hour) or `failed` (it could not be
 * handed to the sender). `null` when none was due: the deployment sends no
 * mail, or an operator had already allowed the address.
 */
export const SignUpMail = Schema.NullOr(
  Schema.Literals(["sent", "held", "failed"]),
);
export type SignUpMail = typeof SignUpMail.Type;

/** An address just allowed, and what became of its mail. */
export class AddressAllowed extends Schema.Class<AddressAllowed>(
  "@durablehooks/tenancy/AddressAllowed",
)({
  ...AllowedAddress.AllowedAddress.fields,
  mail: SignUpMail,
}) {}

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

    /**
     * Allows an address to sign up, and mails it if mail is on and no
     * operator had allowed it yet. Allowing it twice changes nothing.
     */
    readonly allow: (
      operator: Operator,
      input: {
        readonly email: AllowedAddress.EmailAddress;
        readonly reason?: Reason | undefined;
      },
    ) => Effect.Effect<AddressAllowed, PersistenceError>;

    /** Mails an allowed address again that it may create an account. */
    readonly inviteAgain: (
      operator: Operator,
      input: {
        readonly email: AllowedAddress.EmailAddress;
        readonly reason?: Reason | undefined;
      },
    ) => Effect.Effect<
      void,
      | AllowedAddressNotFound
      | MailOff
      | InvitedRecently
      | MailNotSent
      | PersistenceError
    >;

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
        const mails = yield* Effect.serviceOption(InvitationMails);

        /** Mails an address that it may sign up, within the hour's limit. */
        const mailSignUp = (email: string) =>
          Effect.gen(function* () {
            if (Option.isNone(mails)) {
              return yield* new MailOff({
                message: "This deployment sends no mail.",
              });
            }
            const reservation = yield* mails.value.reserve(email);
            yield* reservation.send(
              new SignUpInvitation({
                to: email,
                link: signUpLink(mails.value.dashboard, email),
              }),
            );
          });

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
              const before = yield* repository.find(email);
              yield* repository.add({
                email,
                at: yield* DateTime.now,
                by: operator,
              });
              const stored = yield* repository.find(email);
              const mail: SignUpMail =
                Option.isNone(mails) || Option.isSome(before)
                  ? null
                  : yield* log
                      .record(
                        { operator, action: invite, target: target(email) },
                        mailSignUp(email),
                      )
                      .pipe(
                        Effect.as("sent" as const),
                        Effect.catchTag("InvitedRecently", () =>
                          Effect.succeed("held" as const),
                        ),
                        Effect.catch((error) =>
                          Effect.logWarning(
                            "the mail to an allowed address could not be sent",
                            error,
                          ).pipe(Effect.as("failed" as const)),
                        ),
                      );
              return new AddressAllowed({
                email,
                configured: listed.has(email),
                added: Option.match(stored, {
                  onNone: () => null,
                  onSome: (entry) => ({ at: entry.at, by: entry.by }),
                }),
                mail,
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

        const inviteAddressAgain = Effect.fn("SignUpAllowlist.inviteAgain")(
          function* (
            operator: Operator,
            input: {
              readonly email: AllowedAddress.EmailAddress;
              readonly reason?: Reason | undefined;
            },
          ) {
            const email = normalizeAddress(input.email);
            if (Option.isNone(mails)) {
              return yield* new MailOff({
                message: "This deployment sends no mail.",
              });
            }
            if (
              !listed.has(email) &&
              Option.isNone(yield* repository.find(email))
            ) {
              return yield* new AllowedAddressNotFound({
                email,
                message: "This address is not allowed to sign up.",
              });
            }
            yield* log.record(
              {
                operator,
                action: inviteAgain,
                target: target(email),
                reason: input.reason,
              },
              mailSignUp(email),
            );
          },
        );

        return SignUpAllowlist.of({
          list,
          allow: allowAddress,
          disallow: disallowAddress,
          inviteAgain: inviteAddressAgain,
        });
      }),
    );
}
