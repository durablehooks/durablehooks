/**
 * Whether this browser can use passkeys at all, and what to call this
 * device: asked of the browser, not the server. A browser that cannot is
 * offered no passkey, and is not told why. It does not change while the
 * page is open.
 */
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { PasskeySupport } from "../domain/Passkey.ts";
import { WebAuthn } from "../services/WebAuthn.ts";

export class GetPasskeySupport extends Query.Service<GetPasskeySupport>()(
  "passkeys/GetPasskeySupport",
  {
    success: PasskeySupport,
    staleTime: "Infinity",
  },
) {
  /** The answer, given the browser: a test gives a stand-in. */
  static readonly layerNoDeps = this.toLayer(
    Effect.gen(function* () {
      const webAuthn = yield* WebAuthn;
      return () => webAuthn.support;
    }),
  );

  static readonly layer = this.layerNoDeps.pipe(Layer.provide(WebAuthn.layer));
}
