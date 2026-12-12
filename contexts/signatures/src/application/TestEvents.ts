/**
 * Signing a test event as its source's sender would (docs/signatures.md,
 * "Fixtures", and the test endpoint in "The API"): a body and headers a
 * client chose, signed with the source's own secrets in force, under the
 * scheme routing says the source verifies with, and, when asked, made to
 * fail its check in one way (`Fault`).
 *
 * Signing is the scheme's own `sign`, the one a delivery's provider
 * signature is made fresh with: nothing here names a provider or branches
 * on a pattern. What a scheme signs and does not make (Standard Webhooks'
 * message id, `Scheme.requires`) is given a fresh value where the request
 * lacks it, so any scheme that can sign can sign a test event.
 *
 * What the caller then does with the signed request is receive it, through
 * the same path as a webhook from ingest, which checks it as it checks any.
 *
 * **Why this is not a signing service.** The signed headers are never
 * handed back by itself: the caller receives the request, and its answer
 * says the verdict, never the headers. The request is stored with them, as
 * any webhook's headers are, so someone who may read requests can read the
 * signature; that is a signature over a body the caller chose, in the
 * caller's own environment, with the source's secret, which the caller may
 * already set and replace, and verifying it proves only what the caller
 * could have made it prove. An endpoint that signed a body and answered
 * with the signature would let a key that may read requests, but not
 * secrets, sign anything as a provider for any receiver that trusts that
 * secret; so there is none.
 *
 * - A source that does not verify: without a fault the request is passed
 *   on unsigned, to be received as not checked, as `dh send`'s is; with
 *   one, `TestEventRefused`: there is no check to fail.
 * - A source that verifies with no secret: passed on unsigned, whatever
 *   the fault, and its check fails `NoSecret`, as every webhook's does.
 * - A secret or the key that cannot be read fails the call, as checking
 *   does: nothing is received.
 */
import {
  Array as Arr,
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  Redacted,
  Result,
} from "effect";
import { Mac, SecureRandom } from "effect/crypto";
import { Hex } from "effect/encoding";
import { type Fault, staleTolerances } from "../domain/Fault.ts";
import type { Key } from "../domain/Key.ts";
import type { ValueRead } from "../domain/Pattern.ts";
import type { Scheme } from "../domain/Scheme.ts";
import { type Headers, headerOf } from "../domain/SignedRequest.ts";
import * as SigningSecret from "../domain/SigningSecret.ts";
import type { SecretsKeyUnavailable, SecretUnreadable } from "./Cipher.ts";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { TestEventRefused } from "./TestEventRefused.ts";
import { Verification } from "./Verification.ts";

/** A request to sign: what the client sent. */
export interface TestRequest {
  readonly headers: Headers;
  readonly body: Uint8Array;
}

export interface SignTestInput {
  readonly environmentId: EnvironmentId;
  readonly source: string;
  /** How routing says the source verifies now; `undefined` if it does not. */
  readonly scheme: Scheme | undefined;
  readonly request: TestRequest;
  /** When it is sent, which is when it is received. */
  readonly at: DateTime.Utc;
  readonly fault: Fault | null;
}

type Unreadable = SecretsKeyUnavailable | SecretUnreadable | PersistenceError;

/** A body changed after it was signed: a newline after it. */
const tamper = (body: Uint8Array): Uint8Array => {
  const changed = new Uint8Array(body.byteLength + 1);
  changed.set(body);
  changed[body.byteLength] = 0x0a;
  return changed;
};

/** `headers` with `value` put where `at` says, unless it is there. */
const withValue = (headers: Headers, at: ValueRead, value: string): Headers => {
  const sent = headerOf(headers, at.header);
  if (at.field === undefined) {
    return sent === undefined || sent.trim() === ""
      ? { ...headers, [at.header]: value }
      : headers;
  }
  const field = `${at.field}=`;
  if (sent === undefined || sent.trim() === "") {
    return { ...headers, [at.header]: `${field}${value}` };
  }
  return sent.split(",").some((item) => item.trim().startsWith(field))
    ? headers
    : { ...headers, [at.header]: `${sent},${field}${value}` };
};

export class TestEvents extends Context.Service<
  TestEvents,
  {
    /** The request as the source's sender would have sent it at `at`. */
    readonly sign: (
      input: SignTestInput,
    ) => Effect.Effect<TestRequest, TestEventRefused | Unreadable>;
  }
>()("@durablehooks/signatures/application/TestEvents") {
  static readonly layer = Layer.effect(
    TestEvents,
    Effect.gen(function* () {
      const verification = yield* Verification;
      return TestEvents.of({ sign: yield* makeSigner(verification.keys) });
    }),
  );
}

/** The same signing and fault injection also runs offline, using a local key. */
export const makeSigner = <E>(
  readKeys: (
    input: Parameters<Verification["Service"]["keys"]>[0],
  ) => Effect.Effect<ReadonlyArray<Key>, E>,
) =>
  Effect.gen(function* () {
    const mac = yield* Mac.Mac;
    const random = yield* SecureRandom.SecureRandom;
    const withRandom = Effect.provideService(SecureRandom.SecureRandom, random);

    /** A key no source has: a fresh secret, made a key by the scheme. */
    const randomKey = Effect.fnUntraced(function* (scheme: Scheme) {
      const fresh = yield* withRandom(SigningSecret.generate());
      // A scheme that reads `user:password` makes no key of the bare
      // secret: given as a password, it makes one.
      const tried = [
        fresh,
        SigningSecret.make(`durablehooks:${Redacted.value(fresh)}`),
      ];
      for (const secret of tried) {
        const made = scheme.key(secret, "current");
        if (Result.isSuccess(made)) {
          return Option.some(made.success);
        }
      }
      return Option.none<Key>();
    });

    /** A fresh value for one a scheme signs and does not make. */
    const freshValue = Effect.map(
      withRandom(
        Effect.flatMap(SecureRandom.SecureRandom, (r) => r.randomBytes(12)),
      ),
      (bytes) => `msg_${Hex.encode(bytes)}`,
    );

    const sign = Effect.fn("TestEvents.sign")(function* (input: SignTestInput) {
      const { scheme, fault, request, source } = input;
      yield* Effect.annotateCurrentSpan({
        "durablehooks.source.name": source,
        "durablehooks.test.fault": fault ?? "none",
      });
      if (scheme === undefined) {
        if (fault !== null) {
          return yield* new TestEventRefused({
            source,
            message: `${source} does not verify, so a fault has nothing to fail. Send without a fault, or set its verify in the config file.`,
          });
        }
        return request;
      }
      if (fault === "unsigned") {
        // Caller-provided headers may include a genuine token or signature.
        const reads = new Set(scheme.reads.map((name) => name.toLowerCase()));
        return {
          ...request,
          headers: Object.fromEntries(
            Object.entries(request.headers).filter(
              ([name]) => !reads.has(name.toLowerCase()),
            ),
          ),
        };
      }
      if (fault === "stale" && scheme.toleranceSeconds === undefined) {
        return yield* new TestEventRefused({
          source,
          message: `${scheme.name} signs no time, so its signature cannot be stale. Try another fault.`,
        });
      }
      const signWith = Option.getOrUndefined(scheme.sign);
      if (signWith === undefined) {
        return yield* new TestEventRefused({
          source,
          message: `${scheme.name} signatures cannot be made here. Send without a fault.`,
        });
      }
      const keys = yield* readKeys({
        environmentId: input.environmentId,
        source,
        scheme,
      });
      // No secret: nothing to sign with, and its check fails `NoSecret`
      // whatever was asked.
      if (!Arr.isReadonlyArrayNonEmpty(keys)) {
        return request;
      }
      let signing: Arr.NonEmptyReadonlyArray<Key> = keys;
      if (fault === "wrong-secret") {
        const wrong = yield* randomKey(scheme);
        if (Option.isNone(wrong)) {
          return yield* new TestEventRefused({
            source,
            message: `No other secret could be made for ${scheme.name}. Try another fault.`,
          });
        }
        signing = [wrong.value];
      }
      let headers = request.headers;
      for (const at of scheme.requires) {
        headers = withValue(headers, at, yield* freshValue);
      }
      const signedAt =
        fault === "stale"
          ? DateTime.subtract(input.at, {
              seconds: staleTolerances * (scheme.toleranceSeconds ?? 0),
            })
          : input.at;
      const signature = yield* signWith(
        { headers, body: request.body },
        signing,
        signedAt,
      ).pipe(
        Effect.provideService(Mac.Mac, mac),
        Effect.mapError(
          (cannot) => new TestEventRefused({ source, message: cannot.message }),
        ),
      );
      return {
        headers: { ...headers, ...signature },
        body: fault === "tampered" ? tamper(request.body) : request.body,
      };
    });

    return sign;
  });
