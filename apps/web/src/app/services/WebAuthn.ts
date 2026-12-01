/**
 * The browser's side of a passkey: the sheet it shows to make one or to
 * sign in with one, through `@simplewebauthn/browser`, which turns the
 * sign-in system's options into what `navigator.credentials` takes and the
 * answer back into JSON, and says why a sheet ended without a passkey
 * where the browser lets it be known. It makes no request of its own.
 *
 * Only a browser has this, so a test gives a stand-in. What the sheet
 * answers is a passkey's signature over a challenge: not a password, but
 * enough to sign in with for a few minutes, so it goes from here straight
 * into the request that sends it, inside one Command, and never into a
 * Model, a message or a prop.
 */
import {
  type AuthenticationResponseJSON,
  browserSupportsWebAuthn,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
  startAuthentication,
  startRegistration,
  WebAuthnAbortService,
  WebAuthnError,
} from "@simplewebauthn/browser";
import { Context, Effect, Layer, Schema } from "effect";
import { CeremonyEnd, deviceName, PasskeySupport } from "../domain/Passkey.ts";

/** The options to sign in with, as the sign-in system gave them. */
export type RequestOptions = PublicKeyCredentialRequestOptionsJSON;
/** The options to make a passkey with, as the sign-in system gave them. */
export type CreationOptions = PublicKeyCredentialCreationOptionsJSON;
/** A passkey's signature over a challenge, to sign in with. */
export type Assertion = AuthenticationResponseJSON;
/** A new passkey, to add to the account. */
export type Attestation = RegistrationResponseJSON;

/** The sheet ended without a passkey. */
export class CeremonyFailed extends Schema.TaggedError<CeremonyFailed>()(
  "CeremonyFailed",
  { end: CeremonyEnd },
) {}

/** How the browser said a sheet ended, as one of the few ends that matter. */
export const endOf = (error: unknown): CeremonyEnd => {
  if (error instanceof WebAuthnError) {
    switch (error.code) {
      case "ERROR_CEREMONY_ABORTED":
        return "cancelled";
      case "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED":
        return "already-added";
      case "ERROR_AUTHENTICATOR_MISSING_DISCOVERABLE_CREDENTIAL_SUPPORT":
      case "ERROR_AUTHENTICATOR_MISSING_USER_VERIFICATION_SUPPORT":
      case "ERROR_AUTHENTICATOR_NO_SUPPORTED_PUBKEYCREDPARAMS_ALG":
        return "unsuitable";
      case "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY":
        // Closed, timed out, or nothing here for this site: a browser
        // tells these apart to nobody.
        return error.name === "NotAllowedError" ||
          (error.cause instanceof Error &&
            error.cause.name === "NotAllowedError")
          ? "cancelled"
          : "failed";
      default:
        return "failed";
    }
  }
  if (error instanceof Error) {
    if (error.name === "NotAllowedError" || error.name === "AbortError") {
      return "cancelled";
    }
    if (error.name === "InvalidStateError") return "already-added";
    if (/not supported/i.test(error.message)) return "unsupported";
  }
  return "failed";
};

/**
 * One sheet, closed if the Command waiting on it is interrupted (the
 * person left the screen), so a later one can open.
 */
const sheet = <A>(open: () => Promise<A>) =>
  Effect.tryPromise({
    try: open,
    catch: (error) => new CeremonyFailed({ end: endOf(error) }),
  }).pipe(
    Effect.onInterrupt(() =>
      Effect.sync(() => WebAuthnAbortService.cancelCeremony()),
    ),
  );

export class WebAuthn extends Context.Service<
  WebAuthn,
  {
    /** Whether this browser can use passkeys, and what to call this device. */
    readonly support: Effect.Effect<PasskeySupport>;
    /** Shows the sheet that signs in with a passkey this device holds. */
    readonly authenticate: (
      options: RequestOptions,
    ) => Effect.Effect<Assertion, CeremonyFailed>;
    /** Shows the sheet that makes a new passkey on this device. */
    readonly register: (
      options: CreationOptions,
    ) => Effect.Effect<Attestation, CeremonyFailed>;
  }
>()("@durablehooks/web/app/WebAuthn") {
  static readonly layer = Layer.succeed(
    WebAuthn,
    WebAuthn.of({
      support: Effect.sync(
        () =>
          new PasskeySupport({
            supported: browserSupportsWebAuthn(),
            device: deviceName(globalThis.navigator?.userAgent ?? ""),
          }),
      ),
      authenticate: (options) =>
        sheet(() => startAuthentication({ optionsJSON: options })),
      register: (options) =>
        sheet(() => startRegistration({ optionsJSON: options })),
    }),
  );
}
