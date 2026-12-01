/**
 * A scheme: how one source is verified, ready to run. A pattern with its
 * settings bound (a preset's, with its tolerance applied, or a config
 * file's own), the mode, and the preset when there is one.
 *
 * It is what every caller holds: the object when a webhook arrives, `dh
 * verify`, a dashboard's steps. None of them knows which pattern it is
 * running, so none branches on one. `Presets.resolve` makes it from a
 * source's `verify`.
 */
import {
  type Array as Arr,
  type DateTime,
  type Effect,
  Option,
  type Result,
  Schema,
} from "effect";
import type { Mac } from "effect/crypto";
import type { Check } from "./Check.ts";
import * as FailureReason from "./FailureReason.ts";
import type { Key } from "./Key.ts";
import type { Standing } from "./KeyLabel.ts";
import type {
  CannotSign,
  InvalidSecret,
  Pattern,
  ValueRead,
} from "./Pattern.ts";
import { type PatternName, patterns, type SettingsOf } from "./Patterns.ts";
import type { Preset } from "./Preset.ts";
import type { Headers, SignedRequest } from "./SignedRequest.ts";
import type { SigningSecret } from "./SigningSecret.ts";

/**
 * What a source does with a failed check: `enforce` holds the request
 * back, `report` records the verdict and delivers it anyway.
 */
export const Mode = Schema.Literals(["enforce", "report"]);
export type Mode = typeof Mode.Type;

export const defaultMode: Mode = "enforce";

export interface Scheme {
  /** The preset's name, else the pattern's: what a person reads it as. */
  readonly name: string;
  readonly pattern: PatternName;
  readonly settings: SettingsOf[PatternName];
  readonly mode: Mode;
  readonly preset: Option.Option<Preset>;
  /** See `Pattern.key`. */
  readonly key: (
    secret: SigningSecret,
    standing: Standing,
  ) => Result.Result<Key, InvalidSecret>;
  /** See `Pattern.verify`: `at` is when the request arrived. */
  readonly verify: (
    request: SignedRequest,
    keys: Arr.NonEmptyReadonlyArray<Key>,
    at: DateTime.Utc,
  ) => Effect.Effect<Check, never, Mac.Mac>;
  /** See `Pattern.sign`. */
  readonly sign: Option.Option<
    (
      request: SignedRequest,
      keys: Arr.NonEmptyReadonlyArray<Key>,
      at: DateTime.Utc,
    ) => Effect.Effect<Headers, CannotSign, Mac.Mac>
  >;
  /** See `Pattern.signsWith`. */
  readonly signsWith: (
    keys: Arr.NonEmptyReadonlyArray<Key>,
  ) => Arr.NonEmptyReadonlyArray<Key>;
  /** See `Pattern.goesStale`. */
  readonly goesStale: boolean;
  /** See `Pattern.toleranceSeconds`: `undefined` when it signs no time. */
  readonly toleranceSeconds: number | undefined;
  /** See `Pattern.requires`. */
  readonly requires: ReadonlyArray<ValueRead>;
  /** See `Pattern.reads`. */
  readonly reads: ReadonlyArray<string>;
  /** A failed check's reason as the sentence a person reads. */
  readonly sentence: (reason: FailureReason.FailureReason) => string;
}

/** Binds a pattern to its settings. */
export const make = <P extends PatternName>(options: {
  readonly pattern: P;
  readonly settings: SettingsOf[P];
  readonly mode: Mode;
  readonly preset: Option.Option<Preset>;
}): Scheme => {
  const { settings, preset } = options;
  const pattern: Pattern<SettingsOf[P]> = patterns[options.pattern];
  const about = Option.getOrUndefined(preset);
  return {
    name: about?.name ?? options.pattern,
    pattern: options.pattern,
    settings,
    mode: options.mode,
    preset,
    key: (secret, standing) => pattern.key(settings, secret, standing),
    verify: (request, keys, at) => pattern.verify(settings, request, keys, at),
    sign: Option.map(
      pattern.sign,
      (sign) =>
        (
          request: SignedRequest,
          keys: Arr.NonEmptyReadonlyArray<Key>,
          at: DateTime.Utc,
        ) =>
          sign(settings, request, keys, at),
    ),
    signsWith: (keys) => pattern.signsWith(settings, keys),
    goesStale: pattern.goesStale(settings),
    toleranceSeconds: pattern.toleranceSeconds(settings),
    requires: pattern.requires(settings),
    reads: pattern.reads(settings),
    sentence: (reason) => FailureReason.sentence(reason, about),
  };
};
