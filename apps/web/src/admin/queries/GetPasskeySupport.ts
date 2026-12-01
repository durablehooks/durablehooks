/**
 * Whether this browser can use passkeys at all: asked of the browser, not
 * the server, and only where the deployment offers them. A browser that
 * cannot is offered no passkey, and is not told why.
 */
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import { WebAuthn } from "../services/WebAuthn.ts";

export class GetPasskeySupport extends Query.Service<GetPasskeySupport>()(
  "session/GetPasskeySupport",
  {
    success: Schema.Boolean,
    staleTime: "Infinity",
  },
) {
  /** The answer, given the browser: a test gives a stand-in. */
  static readonly layerNoDeps = this.toLayer(
    Effect.gen(function* () {
      const webAuthn = yield* WebAuthn;
      return () => webAuthn.supported;
    }),
  );

  static readonly layer = this.layerNoDeps.pipe(Layer.provide(WebAuthn.layer));
}
