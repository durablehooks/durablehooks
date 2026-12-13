/**
 * The use case of verifying a webhook from a source: the source's secrets
 * in force, made into keys under the source's scheme, and the check of the
 * request with them (docs/signatures.md, "Verifying, when a webhook is
 * received").
 *
 * The scheme is its caller's to give: what routing says of the source,
 * read with `schemeOf`. The routing context keeps a source's `verify` as
 * it was written and never reads it; this module is where it gets its
 * meaning, so a caller holding routing and a source's name needs only
 * `schemeOf` and `check`. The same two serve checking a held request again
 * and signing a test event (`keys`), so all three verify one way.
 *
 * **Keys.** Each secret in force, the current first, is made a key by the
 * scheme (`Scheme.key`). A secret the scheme cannot make a key of (one set
 * while the source verified another way, say) is passed over: it is never
 * one a sender signed with under this scheme. With none left, the check is
 * `Check.noSecret`, and the request fails for `NoSecret`, as it does with
 * no secret set. A secret is refused when it is set for a source whose
 * scheme cannot use it, so this happens only once routing changes how a
 * source verifies.
 *
 * **Not a verdict.** A key that cannot be read (`SecretsKeyUnavailable`),
 * a secret that does not decrypt (`SecretUnreadable`) or storage that
 * fails is never read as a verdict, nor as "no secret": the call fails, and
 * the caller asks the sender to try again.
 *
 * Nothing of a secret or a key is put in a span or a log line: only the
 * source, the scheme's name and the verdict.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import {
  Array as Arr,
  Context,
  type DateTime,
  Effect,
  Layer,
  Result,
  Schema,
} from "effect";
import { Mac } from "effect/crypto";
import * as Check from "../domain/Check.ts";
import type { Key } from "../domain/Key.ts";
import * as Presets from "../domain/Presets.ts";
import type { Scheme } from "../domain/Scheme.ts";
import type { SignedRequest } from "../domain/SignedRequest.ts";
import type { SecretsKeyUnavailable, SecretUnreadable } from "./Cipher.ts";
import { InvalidVerify } from "./InvalidVerify.ts";
import { Secrets } from "./Secrets.ts";

const decodeVerify = Schema.decodeUnknownResult(Presets.Verify);

/**
 * The scheme a source runs as, from what routing says of it: `None` when
 * it says nothing, so the source does not verify. A `verify` the registry
 * does not accept is `InvalidVerify`, naming the source.
 */
export const schemeOf = (
  source: string,
  verify: unknown,
): Result.Result<Scheme | undefined, InvalidVerify> => {
  if (verify === undefined) {
    return Result.succeed(undefined);
  }
  return Result.match(decodeVerify(verify), {
    onSuccess: (decoded) => Result.succeed(Presets.resolve(decoded)),
    onFailure: (error) =>
      Result.fail(new InvalidVerify({ source, message: error.message })),
  });
};

/** Which source, of which environment, under which scheme. */
export interface SourceScheme {
  readonly environmentId: EnvironmentId;
  readonly source: string;
  readonly scheme: Scheme;
}

type Unreadable = SecretsKeyUnavailable | SecretUnreadable | PersistenceError;

export class Verification extends Context.Service<
  Verification,
  {
    /**
     * The keys of the source's secrets in force now, the current first,
     * under its scheme: none when it has none the scheme can use.
     */
    readonly keys: (
      input: SourceScheme,
    ) => Effect.Effect<ReadonlyArray<Key>, Unreadable>;

    /**
     * Checks a request from the source with its secrets in force now. `at`
     * is when the request arrived, which a timestamp is read against,
     * however long ago that was.
     */
    readonly check: (
      input: SourceScheme & {
        readonly request: SignedRequest;
        readonly at: DateTime.Utc;
      },
    ) => Effect.Effect<Check.Check, Unreadable>;
  }
>()("@durablehooks/signatures/application/Verification") {
  static readonly layer = Layer.effect(
    Verification,
    Effect.gen(function* () {
      const secrets = yield* Secrets;
      const mac = yield* Mac.Mac;

      const keys = Effect.fn("Verification.keys")(function* (
        input: SourceScheme,
      ) {
        const inForce = yield* secrets.inForce({
          environmentId: input.environmentId,
          kind: "source",
          name: input.source,
        });
        // Each key keeps the stored secret's label, which says when it
        // was set as well, so a verdict names the secret it matched apart
        // from another ending alike.
        const made = inForce.map((entry) =>
          Result.map(
            input.scheme.key(entry.secret, entry.label.standing),
            (key): Key => ({ ...key, label: entry.label }),
          ),
        );
        const usable = Arr.getSuccesses(made);
        const passedOver = made.length - usable.length;
        if (passedOver > 0) {
          yield* Effect.logWarning(
            "secrets the source's scheme cannot use were passed over",
            {
              source: input.source,
              scheme: input.scheme.name,
              count: passedOver,
            },
          );
        }
        return usable;
      });

      const check = Effect.fn("Verification.check")(function* (
        input: SourceScheme & {
          readonly request: SignedRequest;
          readonly at: DateTime.Utc;
        },
      ) {
        yield* Effect.annotateCurrentSpan({
          "durablehooks.source.name": input.source,
          "durablehooks.verification.scheme": input.scheme.name,
        });
        const found = yield* keys(input);
        const checked = Arr.isReadonlyArrayNonEmpty(found)
          ? yield* input.scheme
              .verify(input.request, found, input.at)
              .pipe(Effect.provideService(Mac.Mac, mac))
          : Check.noSecret;
        yield* Effect.annotateCurrentSpan({
          "durablehooks.verification.status": checked.verified
            ? "verified"
            : "failed",
          "durablehooks.verification.reason":
            checked.verdict._tag === "Failed"
              ? checked.verdict.reason._tag
              : "",
        });
        return checked;
      });

      return Verification.of({ keys, check });
    }),
  );
}
