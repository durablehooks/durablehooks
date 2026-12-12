/**
 * Whether this deployment's sign-up is open to anyone
 * (`DURABLEHOOKS_SIGNUP_OPEN`, `SignUpOpen` in the tenancy context), read
 * where the API Worker is built (`Auth.ts`), so Alchemy binds it and a
 * value that is not `true` or `false` stops the deploy.
 *
 * Open sign-up needs mail. With mail, a new account has no session until
 * its address is confirmed by a code sent to it, so opening sign-up lets
 * in anyone who holds a mailbox, and no one who merely types an address.
 * With no mail, an account is signed in the moment it is made, and an
 * open door would let anyone take any address that has no account yet,
 * an operator's or an invited teammate's included. So a stack that opens
 * sign-up without naming a sender (`DURABLEHOOKS_MAIL_FROM`) is stopped
 * when it is planned, deployed or local alike; a local stack opens it with
 * the simulator's mail, which writes each code to a file.
 */
import * as MailFrom from "@durablehooks/email/MailFrom";
import * as SignUpOpen from "@durablehooks/tenancy/domain/SignUpOpen";
import { Effect } from "effect";

/** Whether sign-up is open, on a deployment that does or does not send mail. */
export const read = Effect.fn("OpenSignUp.read")(function* (mail: boolean) {
  const open = yield* SignUpOpen.config;
  if (open && !mail) {
    return yield* Effect.die(
      new Error(
        `${SignUpOpen.settingName}=true needs ${MailFrom.settingName}, so every address is confirmed by code before its account is signed in. Set a sender, or unset ${SignUpOpen.settingName}.`,
      ),
    );
  }
  return open;
});
