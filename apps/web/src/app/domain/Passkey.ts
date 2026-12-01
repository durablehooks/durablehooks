/**
 * A person's passkeys as the dashboard shows them, and what a browser can
 * do about them: whether it can use one at all, and the name a new one is
 * given when the person names none.
 *
 * A passkey is the person's own, not a workspace's: it signs them in to
 * the dashboard, and an operator to the control plane, beside the
 * password, never instead of it.
 *
 * Of what the sign-in system keeps about one, only what a person can use
 * is read: its name, when it was added, and whether it can sync. That last
 * is `deviceType`, which the authenticator said when the passkey was made:
 * `multiDevice` is a passkey a password manager may copy to the person's
 * other devices (backup eligible), `singleDevice` one that never leaves
 * the device that made it. `backedUp` said whether it had synced yet at
 * that moment, and is never brought up to date, so nothing is said of it.
 * There is no "last used".
 */
import { Effect, Schema } from "effect";
import { common, type Refusal } from "./WayIn.ts";

export class Passkey extends Schema.Class<Passkey>(
  "@durablehooks/web/app/Passkey",
)({
  id: Schema.String,
  /** The name it was given, if any. */
  name: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
  createdAt: Schema.DateTimeUtc,
  /** `multiDevice` or `singleDevice`, as the authenticator said. */
  deviceType: Schema.String,
}) {}

/** What this browser can do with passkeys. */
export class PasskeySupport extends Schema.Class<PasskeySupport>(
  "@durablehooks/web/app/PasskeySupport",
)({
  /** Whether it can make and use one at all. */
  supported: Schema.Boolean,
  /** The name a new one is given when the person names none. */
  device: Schema.String,
}) {}

/** What a passkey is, in the one sentence Settings says it in. */
export const explained =
  "A passkey signs you in with this device's fingerprint, face or PIN instead of your password. Your password still works.";

/** A passkey's name as a list shows it. */
export const nameOf = (passkey: Passkey): string =>
  passkey.name === null || passkey.name.trim() === ""
    ? "Passkey"
    : passkey.name;

/**
 * Whether a passkey can sync to the person's other devices, in words, or
 * `undefined` where the sign-in system said neither.
 */
export const reach = (passkey: Passkey): string | undefined => {
  switch (passkey.deviceType) {
    case "multiDevice":
      return "Can sync";
    case "singleDevice":
      return "One device only";
    default:
      return undefined;
  }
};

/** The longest name a passkey is given here. */
export const nameLimit = 64;

/**
 * The name a new passkey is given when the person names none: the browser
 * and the system it runs on, read from the user agent, such as "Chrome on
 * macOS", or "Passkey" when neither can be told.
 */
export const deviceName = (userAgent: string): string => {
  const browser = /Edg\//.test(userAgent)
    ? "Edge"
    : /Firefox\/|FxiOS\//.test(userAgent)
      ? "Firefox"
      : /Chrome\/|CriOS\//.test(userAgent)
        ? "Chrome"
        : /Safari\//.test(userAgent)
          ? "Safari"
          : undefined;
  const system = /iPhone/.test(userAgent)
    ? "iPhone"
    : /iPad/.test(userAgent)
      ? "iPad"
      : /Android/.test(userAgent)
        ? "Android"
        : /CrOS/.test(userAgent)
          ? "ChromeOS"
          : /Mac OS X|Macintosh/.test(userAgent)
            ? "macOS"
            : /Windows/.test(userAgent)
              ? "Windows"
              : /Linux/.test(userAgent)
                ? "Linux"
                : undefined;
  if (browser !== undefined && system !== undefined) {
    return `${browser} on ${system}`;
  }
  return browser ?? system ?? "Passkey";
};

/** The name a passkey is added with: what was typed, or the device's. */
export const chosenName = (typed: string, device: string): string => {
  const trimmed = typed.trim();
  return (trimmed === "" ? device : trimmed).slice(0, nameLimit);
};

/**
 * How a browser's passkey sheet ended without a passkey, as the browser
 * service (`services/WebAuthn.ts`) reads the browser's error:
 *
 * - `cancelled`: the person closed the sheet, or it timed out, or, when
 *   signing in, this device has no passkey for this site. Browsers answer
 *   all three alike, on purpose, so a page cannot learn which passkeys a
 *   device holds.
 * - `already-added`: this device already holds a passkey for this account.
 * - `unsuitable`: no authenticator here can make the kind of passkey the
 *   sign-in system asks for (one that verifies its person and that the
 *   browser can offer without an address).
 * - `unsupported`: this browser cannot use passkeys at all.
 * - `failed`: anything else.
 */
export const CeremonyEnd = Schema.Literals([
  "cancelled",
  "already-added",
  "unsuitable",
  "unsupported",
  "failed",
]);
export type CeremonyEnd = typeof CeremonyEnd.Type;

/** What adding a passkey says when the browser's sheet ended without one. */
export const addEnded = (end: CeremonyEnd): string | null => {
  switch (end) {
    // Nothing went wrong: the person changed their mind.
    case "cancelled":
      return null;
    case "already-added":
      return "This device already has a passkey for your account, so there is nothing to add.";
    case "unsuitable":
      return "This device cannot make a passkey that verifies you with a fingerprint, face or PIN. Try another device, or a password manager that makes passkeys.";
    case "unsupported":
      return "This browser cannot use passkeys.";
    case "failed":
      return "The passkey could not be made on this device. Try again.";
  }
};

/**
 * Why adding, renaming or removing a passkey was refused, in words a person
 * can act on. A session too old to add one (`SESSION_NOT_FRESH`) is not
 * here: Settings says it with a way to sign in again.
 */
export const passkeyRefusal = (refusal: Refusal): string =>
  common(refusal) ??
  (() => {
    switch (refusal.code) {
      case "CHALLENGE_NOT_FOUND":
        return "That took too long, so the passkey was not added. Try again.";
      case "FAILED_TO_VERIFY_REGISTRATION":
        return "The passkey this device made could not be checked, so it was not added. Try again.";
      case "PASSKEY_NEEDS_BROWSER_SESSION":
        return "A passkey is added from a browser signed in to the dashboard.";
      case "EMAIL_NOT_VERIFIED":
        return "Confirm your address before adding a passkey: sign out, and sign in with your password to be sent a code.";
      case "PASSKEY_NOT_FOUND":
        return "That passkey is no longer on your account.";
      default:
        return refusal.status === 401
          ? "You are signed out. Reload the page and sign in again."
          : (refusal.message ?? "That did not work. Try again.");
    }
  })();

/** The refusal that means the session is too old to add a passkey with. */
export const needsFreshSession = (refusal: Refusal): boolean =>
  refusal.code === "SESSION_NOT_FRESH";
