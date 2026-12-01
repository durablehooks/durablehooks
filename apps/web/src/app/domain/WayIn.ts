/**
 * The way in, as steps: the form that signs in or makes an account, and,
 * on a deployment that sends mail, the code that confirms an address,
 * asking for a code to set a new password, and the code with the new
 * password. And what the sign-in system's refusals mean, in words a
 * person can act on.
 *
 * A step is where the person is, never what they typed: an address may be
 * kept, so the code's screen can say where the code went, but a code or a
 * password never is.
 *
 * Which address a step has is the way in's to say (`SignInPage.ts`).
 */
import { UiSchema } from "@effect/ui";
import { Schema } from "effect";

export const Mode = Schema.Literals(["sign-in", "sign-up"]);
export type Mode = typeof Mode.Type;

export const Step = UiSchema.TaggedEnum({
  /** Signing in or making an account. */
  Form: {
    /** Set after a reset: the form says the new password is in place. */
    passwordChanged: Schema.Boolean,
  },
  /** The code mailed to `email`, which confirms it and signs them in. */
  Confirm: { email: Schema.String },
  /** Asking for a code to set a new password. */
  ForgotPassword: {},
  /** The code mailed to `email`, with a new password. */
  ResetPassword: { email: Schema.String },
});
export type Step = typeof Step.Type;

/** The step a person starts on. */
export const start: Step = Step.Form({ passwordChanged: false });

/** Whether a step exists only where mail is sent. */
export const needsMail = (step: Step): boolean => step._tag !== "Form";

/**
 * A refusal of the sign-in system's, as the dashboard keeps it
 * (`SignInRefused`): its status, `0` when nothing answered, its short name
 * for what went wrong, its own words, and how long to wait.
 */
export interface Refusal {
  readonly status: number;
  readonly code: string | null;
  readonly message: string | null;
  readonly retryAfter: number | null;
}

/** A wait of so many seconds, in words: "a second", "40 seconds", "2 minutes". */
export const wait = (seconds: number): string => {
  if (seconds <= 1) return "a second";
  if (seconds < 60) return `${Math.ceil(seconds)} seconds`;
  const minutes = Math.ceil(seconds / 60);
  return minutes === 1 ? "a minute" : `${minutes} minutes`;
};

export const unreachable =
  "Durablehooks could not be reached. Check your connection and try again.";

/** Too many tries, and when to try again if the server said. */
export const tooMany = (retryAfter: number | null): string =>
  retryAfter === null || retryAfter <= 0
    ? "Too many tries. Wait a moment, then try again."
    : `Too many tries. Try again in ${wait(retryAfter)}.`;

export const mailNotSent =
  "The mail with your code could not be sent. Try again in a moment.";

/**
 * What every screen of the way in says alike: nothing answered, too many
 * tries, a mail that could not be sent. `undefined` for a refusal the
 * screen words itself, or leaves to the sign-in system's own words.
 */
export const common = (refusal: Refusal): string | undefined => {
  if (refusal.status === 0) return unreachable;
  if (refusal.status === 429) return tooMany(refusal.retryAfter);
  if (refusal.code === "MAIL_NOT_SENT") return mailNotSent;
  return undefined;
};

/**
 * An address that had its tries at a code for the hour: the sign-in
 * system looks at no code for it until the hour is over, the right one
 * included, whoever typed the others. Said without blame, since the tries
 * may not have been this person's, and with when to come back.
 */
export const codeTriesUsed = (retryAfter: number | null): string =>
  `Too many codes have been tried for this address in the last hour, so none can be checked for now. Try again ${
    retryAfter === null || retryAfter <= 0 ? "later" : `in ${wait(retryAfter)}`
  }, with the code in your newest mail, or send a new one if it has expired.`;

/**
 * Why a code was refused, for the screens that take one. A code works for
 * 10 minutes and for three wrong tries; after that, only a new one does.
 * And an address's codes are tried at most fifteen times an hour.
 */
export const codeRefusal = (refusal: Refusal): string =>
  (refusal.code === "TOO_MANY_CODE_TRIES"
    ? codeTriesUsed(refusal.retryAfter)
    : undefined) ??
  common(refusal) ??
  (() => {
    switch (refusal.code) {
      case "INVALID_OTP":
        return "That code is not the one we sent. Check the newest mail and try again: after three wrong tries, a code stops working and you need a new one.";
      case "OTP_EXPIRED":
        return "That code has expired: a code works for 10 minutes. Send a new one below.";
      case "TOO_MANY_ATTEMPTS":
        return "That code was entered wrong three times, so it no longer works. Send a new one below.";
      case "ACCOUNT_DISABLED":
        return "Your address is confirmed, but this account is disabled, so it cannot be signed in to.";
      case "PASSWORD_TOO_SHORT":
        return "The new password is too short: use at least 8 characters.";
      case "PASSWORD_TOO_LONG":
        return "The new password is too long.";
      default:
        return refusal.message ?? "That did not work. Try again.";
    }
  })();

/**
 * What asking for a code to be sent again says when it is asked: where it
 * goes, and that it may not go at once. The sign-in system sends at most
 * one a minute to an address, and says nothing when it holds one back, so
 * this never promises a new mail.
 */
export const sentAgain = (email: string): string =>
  `If a code can be sent, it is on its way to ${email}. Mail can take a minute, so wait that long before asking again.`;

/**
 * What signing in with a passkey says when the browser's sheet ended
 * without one, by how it ended (`domain/Passkey.ts`, `CeremonyEnd`).
 * Closing the sheet, letting it time out and having no passkey here all
 * look alike to a page, so one gentle line covers the three: the button is
 * still there.
 */
export const passkeySheetEnded = (
  end: "cancelled" | "already-added" | "unsuitable" | "unsupported" | "failed",
): string => {
  switch (end) {
    case "cancelled":
    case "already-added":
      return "No passkey was used. If this device has none for Durablehooks, sign in with your password.";
    case "unsuitable":
    case "unsupported":
      return "This browser cannot sign in with a passkey here. Sign in with your password.";
    case "failed":
      return "The passkey could not be used. Try again, or sign in with your password.";
  }
};

/**
 * Why the sign-in system refused a passkey, in words a person can act on.
 * A passkey it could not verify, and on the control plane one that is not
 * an operator's, get one answer: the server says nothing more of either.
 */
export const passkeyRefusal = (refusal: Refusal): string =>
  common(refusal) ??
  (() => {
    switch (refusal.code) {
      case "CHALLENGE_NOT_FOUND":
        return "That took too long, and the request expired. Try again.";
      case "PASSKEY_NOT_FOUND":
        return "That passkey was removed from its account, so it no longer signs in. Sign in with your password.";
      case "ACCOUNT_DISABLED":
        return "This account is disabled, so it cannot be signed in to.";
      case "EMAIL_NOT_VERIFIED":
        return "Your address is not confirmed yet. Sign in with your password: a code will be sent to confirm it.";
      default:
        return "That passkey did not work. Try again, or sign in with your password.";
    }
  })();
