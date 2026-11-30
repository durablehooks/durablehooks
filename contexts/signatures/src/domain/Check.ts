/**
 * What checking a request's signature found: every step taken, in order,
 * and the verdict.
 *
 * A check is a result, never an error: a forged, stale or unsigned request
 * is a failed verdict with one reason (`FailureReason.ts`), and a pattern
 * stops at the first step that fails. The steps are what the dashboard's
 * Verification card and `dh verify` print; the verdict is what a request
 * is stored with.
 *
 * Every field is a string, a number, a boolean or an array of them, so a
 * check crosses the Worker and object boundary as the JSON its Schema
 * gives and survives structured clone. Times are ISO strings for that
 * reason. Nothing in a check is a signature: not the one sent, and never
 * the one expected.
 */
import { DateTime, Schema } from "effect";
import {
  Compared,
  FailureReason,
  MalformedHeader,
  MissingHeader,
  NoMatch,
  NoSecret,
  TimestampOutside,
} from "./FailureReason.ts";
import { KeyLabel } from "./KeyLabel.ts";

/** A header the scheme reads was looked for. */
export class HeaderFound extends Schema.TaggedClass<HeaderFound>()(
  "HeaderFound",
  { header: Schema.String, passed: Schema.Boolean },
) {}

/** What a header is read for. */
export const Reading = Schema.Literals([
  "signature",
  "timestamp",
  "id",
  "token",
  "credentials",
]);
export type Reading = typeof Reading.Type;

/** A header was read as the scheme writes it. */
export class HeaderRead extends Schema.TaggedClass<HeaderRead>()("HeaderRead", {
  header: Schema.String,
  reading: Reading,
  passed: Schema.Boolean,
  /** How many signatures it carried, when it carries signatures. */
  count: Schema.optionalKey(Schema.Number),
}) {}

/** The signature's timestamp was compared with when the request arrived. */
export class TimestampWithin extends Schema.TaggedClass<TimestampWithin>()(
  "TimestampWithin",
  {
    header: Schema.String,
    passed: Schema.Boolean,
    /** When the sender says it signed, as an ISO time. */
    signedAt: Schema.String,
    /** When the request arrived, as an ISO time. */
    arrivedAt: Schema.String,
    /** Arrival minus signing, in whole seconds. */
    differenceSeconds: Schema.Number,
    toleranceSeconds: Schema.Number,
  },
) {}

/** What the request carried was compared with each secret in turn. */
export class SignatureMatched extends Schema.TaggedClass<SignatureMatched>()(
  "SignatureMatched",
  {
    compared: Compared,
    passed: Schema.Boolean,
    /** The secret that matched, or `null`. */
    matched: Schema.NullOr(KeyLabel),
    tried: Schema.Array(KeyLabel),
  },
) {}

export const Step = Schema.Union([
  HeaderFound,
  HeaderRead,
  TimestampWithin,
  SignatureMatched,
]);
export type Step = typeof Step.Type;

/** The request is from whoever holds the secret `key` names. */
export class Verified extends Schema.TaggedClass<Verified>()("Verified", {
  key: KeyLabel,
}) {}

/** It is not, or it could not be told, for one reason. */
export class Failed extends Schema.TaggedClass<Failed>()("Failed", {
  reason: FailureReason,
}) {}

export const Verdict = Schema.Union([Verified, Failed]);
export type Verdict = typeof Verdict.Type;

export class Check extends Schema.Class<Check>(
  "@durablehooks/signatures/Check",
)({
  steps: Schema.Array(Step),
  verdict: Verdict,
}) {
  get verified(): boolean {
    return this.verdict._tag === "Verified";
  }
}

/** A check that passed every step. */
export const verified = (steps: ReadonlyArray<Step>, key: KeyLabel): Check =>
  new Check({ steps, verdict: new Verified({ key }) });

/** A check that stopped at its last step, for `reason`. */
export const failed = (
  steps: ReadonlyArray<Step>,
  reason: FailureReason,
): Check => new Check({ steps, verdict: new Failed({ reason }) });

/**
 * The check of a source that verifies and has no secret: no step is
 * taken. A pattern is never asked without a key, so its caller says this.
 */
export const noSecret: Check = failed([], new NoSecret());

/** The check of a header that is not there. */
export const missing = (steps: ReadonlyArray<Step>, header: string): Check =>
  failed(
    [...steps, new HeaderFound({ header, passed: false })],
    new MissingHeader({ header }),
  );

/** The check of a header that could not be read. */
export const malformed = (
  steps: ReadonlyArray<Step>,
  header: string,
  reading: Reading,
  problem: string,
): Check =>
  failed(
    [...steps, new HeaderRead({ header, reading, passed: false })],
    new MalformedHeader({ header, problem }),
  );

/** A moment as a check writes it. */
export const isoOf = (at: DateTime.Utc): string => DateTime.formatIso(at);

/**
 * The timestamp step: `signedSeconds` against the arrival `at`, both read
 * as whole seconds. Within when they are at most `toleranceSeconds` apart,
 * either way. With the reason when they are not.
 */
export const timestamp = (options: {
  readonly header: string;
  readonly signedSeconds: number;
  readonly at: DateTime.Utc;
  readonly toleranceSeconds: number;
}): { readonly step: TimestampWithin; readonly outside?: TimestampOutside } => {
  const arrivedSeconds = Math.floor(DateTime.toEpochMillis(options.at) / 1000);
  const differenceSeconds = arrivedSeconds - options.signedSeconds;
  const passed = Math.abs(differenceSeconds) <= options.toleranceSeconds;
  const step = new TimestampWithin({
    header: options.header,
    passed,
    signedAt: isoOf(DateTime.makeUnsafe(options.signedSeconds * 1000)),
    arrivedAt: isoOf(options.at),
    differenceSeconds,
    toleranceSeconds: options.toleranceSeconds,
  });
  return passed
    ? { step }
    : {
        step,
        outside: new TimestampOutside({
          differenceSeconds,
          toleranceSeconds: options.toleranceSeconds,
        }),
      };
};

/**
 * The matching step and the verdict: the first key that matched, or
 * `NoMatch` naming every key tried.
 */
export const matched = (
  steps: ReadonlyArray<Step>,
  compared: Compared,
  tried: ReadonlyArray<KeyLabel>,
  match: KeyLabel | undefined,
): Check => {
  const step = new SignatureMatched({
    compared,
    passed: match !== undefined,
    matched: match ?? null,
    tried,
  });
  return match === undefined
    ? failed([...steps, step], new NoMatch({ compared, tried }))
    : verified([...steps, step], match);
};
