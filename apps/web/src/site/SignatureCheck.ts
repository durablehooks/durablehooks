/** Run the CLI's provider checks locally. A second check at signing time can explain
 * an expired signature but can never overturn the original verification result. */
import * as Presets from "@durablehooks/signatures/domain/Presets";
import type { SigningSecret } from "@durablehooks/signatures/domain/SigningSecret";
import { DateTime, Effect, Layer, Option } from "effect";
import { Mac, SecureRandom } from "effect/crypto";
import { type Provider, providers } from "./ToolEvents.ts";

export const cryptoLayer = Mac.layerWebCrypto.pipe(
  Layer.provide(SecureRandom.layerWebCrypto),
);

export const inspect = Effect.fn("SignatureCheck.inspect")(function* (input: {
  readonly provider: Provider;
  readonly secret: SigningSecret;
  readonly body: Uint8Array;
  readonly header: string;
  readonly at: DateTime.Utc;
  readonly generate: boolean;
}) {
  const scheme = Presets.resolve(input.provider);
  const key = yield* Effect.fromResult(scheme.key(input.secret, "current"));
  const name = providers[input.provider].header.toLowerCase();
  const headers = input.generate
    ? yield* Option.getOrThrow(scheme.sign)(
        { headers: {}, body: input.body },
        [key],
        input.at,
      )
    : { [name]: input.header };
  const request = { headers, body: input.body };
  const checked = yield* scheme.verify(request, [key], input.at);
  const timestamp = checked.steps.find(
    (step) => step._tag === "TimestampWithin",
  );
  const comparison =
    timestamp && !timestamp.passed
      ? yield* scheme.verify(
          request,
          [key],
          DateTime.makeUnsafe(timestamp.signedAt),
        )
      : checked;
  const matched = comparison.steps.find(
    (step) => step._tag === "SignatureMatched",
  )?.passed;
  const count = checked.steps.find(
    (step) => step._tag === "HeaderRead" && step.count !== undefined,
  );
  return {
    header: headers[name]!,
    verified: checked.verified,
    signatures: count?._tag === "HeaderRead" ? count.count : undefined,
    timestamp,
    matched,
    problem:
      checked.verdict._tag === "Failed"
        ? scheme.sentence(checked.verdict.reason)
        : "",
  };
});
