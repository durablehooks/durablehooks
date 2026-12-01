/**
 * The browser's side of signing in with a passkey: the sheet it shows,
 * through `@simplewebauthn/browser`, which turns the sign-in system's
 * options into what `navigator.credentials.get` takes and the answer back
 * into JSON, and says why a sheet ended without a passkey where the
 * browser lets it be known. It makes no request of its own.
 *
 * The control plane only signs in with a passkey: an operator adds theirs
 * in the dashboard's Settings, on the web origin. This is the dashboard's
 * service of the same name, cut down to that, since neither app imports
 * the other.
 *
 * Only a browser has this, so a test gives a stand-in. What the sheet
 * answers is a passkey's signature over a challenge, enough to sign in
 * with for a few minutes, so it goes from here straight into the request
 * that sends it, inside one Command, and never into a Model, a message or
 * a prop.
 */
import {
  type AuthenticationResponseJSON,
  browserSupportsWebAuthn,
  type PublicKeyCredentialRequestOptionsJSON,
  startAuthentication,
  WebAuthnAbortService,
  WebAuthnError,
} from "@simplewebauthn/browser";
import { Context, Effect, Layer, Schema } from "effect";

/** The options to sign in with, as the sign-in system gave them. */
export type RequestOptions = PublicKeyCredentialRequestOptionsJSON;
/** A passkey's signature over a challenge, to sign in with. */
export type Assertion = AuthenticationResponseJSON;

/**
 * How the sheet ended without a passkey: closed, timed out or nothing here
 * for this site (`cancelled`: browsers tell these apart to nobody), this
 * browser cannot (`unsupported`), or anything else (`failed`).
 */
export const CeremonyEnd = Schema.Literals([
  "cancelled",
  "unsupported",
  "failed",
]);
export type CeremonyEnd = typeof CeremonyEnd.Type;

/** The sheet ended without a passkey. */
export class CeremonyFailed extends Schema.TaggedError<CeremonyFailed>()(
  "CeremonyFailed",
  { end: CeremonyEnd },
) {}

/** How the browser said a sheet ended, as one of the few ends that matter. */
export const endOf = (error: unknown): CeremonyEnd => {
  if (error instanceof WebAuthnError) {
    if (error.code === "ERROR_CEREMONY_ABORTED") return "cancelled";
    if (error.code === "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY") {
      return error.name === "NotAllowedError" ||
        (error.cause instanceof Error && error.cause.name === "NotAllowedError")
        ? "cancelled"
        : "failed";
    }
    return "failed";
  }
  if (error instanceof Error) {
    if (error.name === "NotAllowedError" || error.name === "AbortError") {
      return "cancelled";
    }
    if (/not supported/i.test(error.message)) return "unsupported";
  }
  return "failed";
};

export class WebAuthn extends Context.Service<
  WebAuthn,
  {
    /** Whether this browser can use passkeys at all. */
    readonly supported: Effect.Effect<boolean>;
    /** Shows the sheet that signs in with a passkey this device holds. */
    readonly authenticate: (
      options: RequestOptions,
    ) => Effect.Effect<Assertion, CeremonyFailed>;
  }
>()("@durablehooks/web/admin/WebAuthn") {
  static readonly layer = Layer.succeed(
    WebAuthn,
    WebAuthn.of({
      supported: Effect.sync(browserSupportsWebAuthn),
      authenticate: (options) =>
        Effect.tryPromise({
          try: () => startAuthentication({ optionsJSON: options }),
          catch: (error) => new CeremonyFailed({ end: endOf(error) }),
        }).pipe(
          // The person left the screen: close the sheet.
          Effect.onInterrupt(() =>
            Effect.sync(() => WebAuthnAbortService.cancelCeremony()),
          ),
        ),
    }),
  );
}
