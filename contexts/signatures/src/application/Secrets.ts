/**
 * The use cases of an environment's secrets, and the only way to them.
 *
 * - A **source's** secret is a provider's: a person sets it, and it is
 *   never shown again, only its last four characters. Setting one where
 *   one is set replaces it, and every previous one an earlier roll kept:
 *   it is then the only one. With a time to keep the old one, it is a
 *   roll, and the old one stays accepted beside it until then. A secret
 *   set is never also kept as a previous one: set again with a keep, the
 *   one in force is a set, not a roll, and changes nothing about what is
 *   accepted, and one an earlier roll kept becomes current and is no
 *   longer listed as previous.
 * - A **destination's** secret is ours: made the first time it is needed
 *   (a reveal now, a delivery handed out once deliveries are signed), and
 *   kept by the destination's name for good, so a destination taken out of
 *   routing and put back has the secret it had. It can be revealed at any
 *   time and rolled.
 *
 * `inForce` and `signingSecrets` are for verifying a webhook and signing a
 * delivery: every secret accepted at a moment, decrypted, each labelled
 * current or previous, for a `Scheme` to make keys of.
 *
 * A secret is decrypted only when one of those asks, and kept nowhere. No
 * secret is put in a span, a log line, an error or the change log, whose
 * events name it by its last four. A key that cannot be read fails the
 * call (`SecretsKeyUnavailable`): nothing is written unencrypted, and no
 * secret is ever read as missing for it.
 *
 * Encrypting is waited on, and other calls to the environment run
 * meanwhile, so each change is written only over what it read
 * (`SecretRepository.write`) and is read and made again when something
 * else wrote first. Two reveals of a destination at once make one secret.
 *
 * `reseal` re-encrypts every stored secret that is not under the key the
 * cipher now seals with, for rotating that key (docs/signatures.md, "The
 * secrets key's life"). It changes no secret, so it writes nothing to the
 * change log, and is harmless to repeat: a second run finds nothing to do.
 */
import { InvalidSecret } from "../domain/Pattern.ts";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import {
  Array as Arr,
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Order,
  Redacted,
} from "effect";
import { Mac, SecureRandom } from "effect/crypto";
import { KeyLabel } from "../domain/KeyLabel.ts";
import { maxInForce } from "../domain/Rolling.ts";
import {
  type SecretEvent,
  SecretRemoved,
  SecretRolled,
  SecretSet,
} from "../domain/SecretEvent.ts";
import {
  type SecretKind,
  SecretRecord,
  type StoredSecret,
} from "../domain/SecretRecord.ts";
import { type SecretSummary, summarize } from "../domain/SecretSummary.ts";
import * as SigningSecret from "../domain/SigningSecret.ts";
import {
  Cipher,
  type SecretsKeyUnavailable,
  type SecretUnreadable,
} from "./Cipher.ts";
import { SecretNotFound } from "./SecretNotFound.ts";
import { SecretRepository, type SecretsOfName } from "./SecretRepository.ts";
import { TooManySecrets } from "./TooManySecrets.ts";

/** A secret accepted now, decrypted, with how a check names it. */
export interface SecretInForce {
  readonly secret: SigningSecret.SigningSecret;
  /** Its last four and whether it is the current one: `Scheme.key`'s standing. */
  readonly label: KeyLabel;
}

/** A destination's current secret, decrypted, with its record. */
export interface RevealedSecret {
  readonly secret: SigningSecret.SigningSecret;
  readonly record: SecretRecord;
}

/** What re-encrypting an environment's secrets did: counts, and nothing else. */
export interface Resealed {
  /** Rows now sealed under the key the cipher seals with. */
  readonly resealed: number;
  /**
   * Rows that did not decrypt (their key is not bound, or they are
   * damaged), left as they are.
   */
  readonly unreadable: number;
}

/** Who set a secret, and in which environment: every change carries both. */
interface Setting {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  /** A short label of who asked (`SecretRecord.setBy`). */
  readonly setBy: string;
}

const newestFirst = Order.flip(
  Order.mapInput(Order.Number, (stored: StoredSecret) => stored.record.version),
);

/** Who made a destination's secret when no person asked for it. */
export const madeByService = "durablehooks";

const encoder = new TextEncoder();

/** How often a change is read and made again before giving up. */
const maxTries = 5;

const changedMeanwhile = (operation: string) =>
  new PersistenceError({
    operation,
    cause: `the secrets changed ${maxTries} times while one was being written`,
  });

export class Secrets extends Context.Service<
  Secrets,
  {
    /**
     * Sets a source's secret. With `keepPreviousSeconds` above 0 it is a
     * roll: the current one stays accepted that long beside the new one.
     * At 0 the new one is the only one: every other, previous ones kept
     * by an earlier roll included, is no longer accepted. Answers the
     * source's secrets as they now are.
     */
    readonly setSource: (
      input: Setting & {
        readonly initial?: boolean;
        readonly reservationVersion?: number;
        readonly secret: SigningSecret.SigningSecret;
        readonly keepPreviousSeconds: number;
      },
    ) => Effect.Effect<
      SecretSummary,
      InvalidSecret | TooManySecrets | SecretsKeyUnavailable | PersistenceError
    >;

    /** Removes a source's secret, and the previous ones beside it. */
    readonly removeSource: (
      name: string,
    ) => Effect.Effect<void, SecretNotFound | PersistenceError>;

    /** A destination's current secret, made the first time it is asked for. */
    readonly revealDestination: (
      input: Setting,
    ) => Effect.Effect<
      RevealedSecret,
      SecretsKeyUnavailable | SecretUnreadable | PersistenceError
    >;

    /**
     * Gives a destination a new secret, keeping the current one accepted
     * for `keepPreviousSeconds`. At 0 the new one is the only one, as for
     * a source. Answers the new one.
     */
    readonly rollDestination: (
      input: Setting & { readonly keepPreviousSeconds: number },
    ) => Effect.Effect<
      RevealedSecret,
      TooManySecrets | SecretsKeyUnavailable | PersistenceError
    >;

    /** What is set, of every kind and name: never a secret. */
    readonly list: Effect.Effect<
      ReadonlyArray<SecretSummary>,
      PersistenceError
    >;

    /**
     * Every secret of a name accepted now, decrypted, the current first:
     * none when it has none. For verifying a webhook from a source.
     */
    readonly inForce: (input: {
      readonly environmentId: EnvironmentId;
      readonly kind: SecretKind;
      readonly name: string;
    }) => Effect.Effect<
      ReadonlyArray<SecretInForce>,
      SecretsKeyUnavailable | SecretUnreadable | PersistenceError
    >;

    /**
     * Every secret a destination's deliveries are signed with now, the
     * current first, its first made if it has none. For signing a delivery.
     */
    readonly signingSecrets: (input: {
      readonly environmentId: EnvironmentId;
      readonly name: string;
    }) => Effect.Effect<
      Arr.NonEmptyReadonlyArray<SecretInForce>,
      SecretsKeyUnavailable | SecretUnreadable | PersistenceError
    >;

    /**
     * Re-encrypts, under the key the cipher seals with now, every secret
     * stored under another, in force or not. Each is written back only
     * over the row as it was read: one deleted or replaced meanwhile is
     * left to what replaced it, which is sealed under the key now. One that
     * does not decrypt is left as it is, and counted. A key that cannot be
     * read fails the call, which may be run again.
     */
    readonly reseal: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<Resealed, SecretsKeyUnavailable | PersistenceError>;
  }
>()("@durablehooks/signatures/application/Secrets") {
  static readonly layer = Layer.effect(
    Secrets,
    Effect.gen(function* () {
      const repository = yield* SecretRepository;
      const cipher = yield* Cipher;
      const random = yield* SecureRandom.SecureRandom;

      const generate = SigningSecret.generate().pipe(
        Effect.provideService(SecureRandom.SecureRandom, random),
      );

      const annotate = (kind: SecretKind, name: string) =>
        Effect.annotateCurrentSpan({
          "durablehooks.secret.kind": kind,
          "durablehooks.secret.name": name,
        });

      const currentOf = (found: SecretsOfName) =>
        found.inForce.find((stored) => stored.record.acceptedUntil === null);

      const decrypt = (environmentId: EnvironmentId, stored: StoredSecret) =>
        cipher.decrypt(
          {
            environmentId,
            kind: stored.record.kind,
            name: stored.record.name,
            version: stored.record.version,
          },
          stored.sealed,
        );

      /**
       * The versions among `stored` that hold `secret` itself. Each is
       * opened here, inside the object, as a check opens them, and compared
       * in constant time; nothing of either is kept, logged or spanned. One
       * that cannot be opened now, because it does not decrypt or because
       * the key version that sealed it cannot be read, cannot be told
       * apart, so it is taken as another secret and kept as it would have
       * been: the comparison only ever spares a duplicate, and never stops
       * a change that would go through without it. The key it seals the
       * new secret with is asked for apart, when it is encrypted.
       */
      const repeating = Effect.fnUntraced(function* (
        environmentId: EnvironmentId,
        stored: ReadonlyArray<StoredSecret>,
        secret: SigningSecret.SigningSecret,
      ) {
        const wanted = encoder.encode(Redacted.value(secret));
        const repeats: Array<StoredSecret> = [];
        for (const one of stored) {
          const same = yield* decrypt(environmentId, one).pipe(
            Effect.map((opened) =>
              Mac.timingSafeEqual(
                encoder.encode(Redacted.value(opened)),
                wanted,
              ),
            ),
            Effect.catchTags({
              SecretUnreadable: () => Effect.succeed(false),
              SecretsKeyUnavailable: () => Effect.succeed(false),
            }),
          );
          if (same) {
            repeats.push(one);
          }
        }
        return repeats;
      });

      /**
       * One attempt at making `secret` the name's current one, over what
       * `found` read at `now`: refused (`None`) when something was stored
       * under the name meanwhile. `roll` says the change is a roll, which
       * the change log tells apart from a set when there was a secret.
       */
      const attempt = Effect.fnUntraced(function* (
        setting: Setting & {
          readonly kind: SecretKind;
          readonly reservationVersion?: number;
        },
        found: SecretsOfName,
        now: DateTime.Utc,
        options: {
          readonly secret: SigningSecret.SigningSecret;
          readonly keepPreviousSeconds: number;
          readonly roll: boolean;
        },
      ) {
        const { environmentId, kind, name, setBy } = setting;
        const current = currentOf(found);
        const keepingAny =
          current !== undefined && options.keepPreviousSeconds > 0;
        // A secret set is never also kept as a previous one: setting the
        // one in force again with a keep would otherwise keep it as its
        // own previous, listed twice and said to be rolled to itself, and
        // setting one an earlier roll kept would list it twice. Keeping
        // nothing deletes them all anyway, so only a keep compares.
        const repeated = keepingAny
          ? yield* repeating(environmentId, found.inForce, options.secret)
          : [];
        const isRepeated = (stored: StoredSecret) =>
          repeated.some(
            (repeat) => repeat.record.version === stored.record.version,
          );
        const previous = found.inForce.filter(
          (stored) =>
            stored.record.acceptedUntil !== null && !isRepeated(stored),
        );
        // The current one is kept only when it is not the new one again.
        const keeping =
          keepingAny && current !== undefined && !isRepeated(current);
        // Keeping nothing leaves the new one alone, so it is never refused;
        // what the new one repeats is not counted, as it is not kept.
        if (keeping && 1 + previous.length + 1 > maxInForce) {
          const ends = Arr.sort(
            previous.flatMap((stored) =>
              stored.record.acceptedUntil === null
                ? []
                : [stored.record.acceptedUntil],
            ),
            DateTime.Order,
          );
          return yield* new TooManySecrets({
            kind,
            name,
            max: maxInForce,
            freeAt: DateTime.formatIso(ends[0] ?? now),
          });
        }
        const version = found.latestVersion + 1;
        const sealed = yield* cipher.encrypt(
          { environmentId, kind, name, version },
          options.secret,
        );
        // With a keep, the previous ones the new one does not repeat stay as
        // they are, even when the current one is repeated and dropped, so
        // the change is written in the keep's mode (`currentUntil`) with the
        // repeated ones dropped; only a current one kept has an end to say.
        const keptUntil = keepingAny
          ? Option.some(
              DateTime.addDuration(
                now,
                Duration.seconds(options.keepPreviousSeconds),
              ),
            )
          : Option.none<DateTime.Utc>();
        const until = keeping ? keptUntil : Option.none<DateTime.Utc>();
        const record = new SecretRecord({
          kind,
          name,
          version,
          lastFour: SigningSecret.lastFour(options.secret),
          setAt: now,
          setBy,
          acceptedUntil: null,
        });
        // Set again, the current one is not rolled to anything: it is a set.
        const event: SecretEvent =
          current !== undefined && options.roll && !isRepeated(current)
            ? new SecretRolled({
                kind,
                name,
                lastFour: record.lastFour,
                previousLastFour: current.record.lastFour,
                previousUntil: Option.getOrNull(until),
                occurredAt: now,
              })
            : new SecretSet({
                kind,
                name,
                lastFour: record.lastFour,
                occurredAt: now,
              });
        const written = yield* repository.write({
          kind,
          name,
          at: now,
          expectedVersion: found.latestVersion,
          ...(setting.reservationVersion !== undefined
            ? { reservationVersion: setting.reservationVersion }
            : {}),
          add: { record, sealed },
          currentUntil: keptUntil,
          drop: repeated,
          events: [event],
        });
        return written ? Option.some(record) : Option.none<SecretRecord>();
      });

      /** Makes `secret` the name's current one, reading again on a clash. */
      const put = Effect.fnUntraced(function* (
        setting: Setting & { readonly kind: SecretKind },
        options: {
          readonly secret: SigningSecret.SigningSecret;
          readonly keepPreviousSeconds: number;
          readonly roll: boolean;
        },
      ) {
        for (let tried = 0; tried < maxTries; tried++) {
          const now = yield* DateTime.now;
          const found = yield* repository.read(setting.kind, setting.name, now);
          const made = yield* attempt(setting, found, now, options);
          if (Option.isSome(made)) {
            return made.value;
          }
        }
        return yield* changedMeanwhile("Secrets.put");
      });

      /** A destination's current secret, made if it has none. */
      const destinationCurrent = Effect.fnUntraced(function* (
        setting: Setting,
      ) {
        for (let tried = 0; tried < maxTries; tried++) {
          const now = yield* DateTime.now;
          const found = yield* repository.read(
            "destination",
            setting.name,
            now,
          );
          const current = currentOf(found);
          if (current !== undefined) {
            return {
              secret: yield* decrypt(setting.environmentId, current),
              record: current.record,
            } satisfies RevealedSecret;
          }
          const secret = yield* generate;
          const made = yield* attempt(
            { ...setting, kind: "destination" },
            found,
            now,
            { secret, keepPreviousSeconds: 0, roll: false },
          ).pipe(
            // Nothing is kept beside a first secret, so there are never
            // too many.
            Effect.catchTag("TooManySecrets", (error) => Effect.die(error)),
          );
          if (Option.isSome(made)) {
            return { secret, record: made.value } satisfies RevealedSecret;
          }
          // Made meanwhile by another call: the next read finds it.
        }
        return yield* changedMeanwhile("Secrets.revealDestination");
      });

      const inForce = Effect.fn("Secrets.inForce")(function* (input: {
        readonly environmentId: EnvironmentId;
        readonly kind: SecretKind;
        readonly name: string;
      }) {
        yield* annotate(input.kind, input.name);
        const found = yield* repository.read(
          input.kind,
          input.name,
          yield* DateTime.now,
        );
        // The current one is always the newest version.
        const ordered = Arr.sort(found.inForce, newestFirst);
        return yield* Effect.forEach(ordered, (stored) =>
          Effect.map(
            decrypt(input.environmentId, stored),
            (secret): SecretInForce => ({
              secret,
              label: new KeyLabel({
                lastFour: stored.record.lastFour,
                standing: stored.record.standing,
                setAt: stored.record.setAt,
              }),
            }),
          ),
        );
      });

      /** One name's summary as it now is. */
      const summaryOf = (kind: SecretKind, name: string) =>
        Effect.gen(function* () {
          const found = yield* repository.read(kind, name, yield* DateTime.now);
          const [summary] = summarize(
            found.inForce.map((stored) => stored.record),
          );
          if (summary === undefined) {
            // Just written, and removed before it could be read back.
            return yield* new PersistenceError({
              operation: "Secrets.setSource",
              cause: "the secret was removed as soon as it was set",
            });
          }
          return summary;
        });

      const reseal = Effect.fn("Secrets.reseal")(function* (
        environmentId: EnvironmentId,
      ) {
        const stored = yield* repository.sealedOtherwise(cipher.sealingVersion);
        let resealed = 0;
        let unreadable = 0;
        for (const { record, sealed } of stored) {
          const address = {
            environmentId,
            kind: record.kind,
            name: record.name,
            version: record.version,
          };
          const secret = yield* cipher.decrypt(address, sealed).pipe(
            Effect.map(Option.some),
            Effect.catchTag("SecretUnreadable", () =>
              Effect.succeed(Option.none<SigningSecret.SigningSecret>()),
            ),
          );
          if (Option.isNone(secret)) {
            unreadable++;
            continue;
          }
          const written = yield* repository.reseal({
            kind: record.kind,
            name: record.name,
            version: record.version,
            from: sealed,
            to: yield* cipher.encrypt(address, secret.value),
          });
          if (written) {
            resealed++;
          }
        }
        return { resealed, unreadable } satisfies Resealed;
      });

      return Secrets.of({
        reseal,
        setSource: Effect.fn("Secrets.setSource")(function* (input) {
          yield* annotate("source", input.name);
          // A provider call may have waited while another writer set a key.
          // Make a single compare-and-set attempt and never rotate that key.
          if (input.initial || input.reservationVersion !== undefined) {
            const now = yield* DateTime.now;
            const found = yield* repository.read("source", input.name, now);
            if (
              found.inForce.length > 0 ||
              Option.isNone(
                yield* attempt({ ...input, kind: "source" }, found, now, {
                  secret: input.secret,
                  keepPreviousSeconds: 0,
                  roll: false,
                }),
              )
            ) {
              return yield* new InvalidSecret({
                message:
                  "Routing changed or the source already has a secret. Check the endpoint before changing it.",
              });
            }
            return yield* summaryOf("source", input.name);
          }
          yield* put(
            { ...input, kind: "source" },
            {
              secret: input.secret,
              keepPreviousSeconds: input.keepPreviousSeconds,
              roll: input.keepPreviousSeconds > 0,
            },
          );
          return yield* summaryOf("source", input.name);
        }),

        removeSource: Effect.fn("Secrets.removeSource")(function* (name) {
          yield* annotate("source", name);
          const now = yield* DateTime.now;
          const found = yield* repository.read("source", name, now);
          const current = currentOf(found);
          if (current === undefined) {
            return yield* new SecretNotFound({ kind: "source", name });
          }
          const removed = yield* repository.remove("source", name, [
            new SecretRemoved({
              kind: "source",
              name,
              lastFour: current.record.lastFour,
              occurredAt: now,
            }),
          ]);
          if (removed === 0) {
            return yield* new SecretNotFound({ kind: "source", name });
          }
        }),

        revealDestination: Effect.fn("Secrets.revealDestination")(
          function* (input) {
            yield* annotate("destination", input.name);
            return yield* destinationCurrent(input);
          },
        ),

        rollDestination: Effect.fn("Secrets.rollDestination")(
          function* (input) {
            yield* annotate("destination", input.name);
            const secret = yield* generate;
            const record = yield* put(
              { ...input, kind: "destination" },
              {
                secret,
                keepPreviousSeconds: input.keepPreviousSeconds,
                roll: true,
              },
            );
            return { secret, record } satisfies RevealedSecret;
          },
        ),

        list: Effect.gen(function* () {
          return summarize(yield* repository.list(yield* DateTime.now));
        }).pipe(Effect.withSpan("Secrets.list")),

        inForce,

        signingSecrets: Effect.fn("Secrets.signingSecrets")(function* (input) {
          const current = yield* destinationCurrent({
            ...input,
            setBy: madeByService,
          });
          const all = yield* inForce({ ...input, kind: "destination" });
          return Arr.isReadonlyArrayNonEmpty(all)
            ? all
            : Arr.of<SecretInForce>({
                secret: current.secret,
                label: new KeyLabel({
                  lastFour: current.record.lastFour,
                  standing: "current",
                }),
              });
        }),
      });
    }),
  );
}
