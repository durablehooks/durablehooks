/**
 * Why a check failed, one reason each, and the sentence a person reads
 * for it.
 *
 * A reason carries what the sentence needs and nothing more: a header's
 * name, what could not be read, how far apart two times were, which
 * secrets were tried by their last characters. Never a signature, and
 * above all never the one the service computed: that would sign any body
 * for whoever can read a request. Every field is a string or a number, so
 * a reason crosses the Worker and object boundary as plain data and is
 * stored with the request as it is.
 */
import { Schema } from "effect";
import { KeyLabel } from "./KeyLabel.ts";

/** The source verifies, and has no secret to verify with. */
export class NoSecret extends Schema.TaggedClass<NoSecret>()("NoSecret", {}) {}

/** A header the scheme reads is not there. */
export class MissingHeader extends Schema.TaggedClass<MissingHeader>()(
  "MissingHeader",
  { header: Schema.String },
) {}

/** A header is there, and is not written as the scheme writes it. */
export class MalformedHeader extends Schema.TaggedClass<MalformedHeader>()(
  "MalformedHeader",
  {
    header: Schema.String,
    /** What was wrong, in our words: never what the header held. */
    problem: Schema.String,
  },
) {}

/** The signature's timestamp is further from the arrival than allowed. */
export class TimestampOutside extends Schema.TaggedClass<TimestampOutside>()(
  "TimestampOutside",
  {
    /**
     * Arrival minus signing, in whole seconds: positive when it was signed
     * before it arrived, negative when its timestamp is in the future.
     */
    differenceSeconds: Schema.Number,
    toleranceSeconds: Schema.Number,
  },
) {}

/** What a pattern compares with its secret. */
export const Compared = Schema.Literals(["signature", "token", "credentials"]);
export type Compared = typeof Compared.Type;

/** Nothing the request carried matched any secret tried. */
export class NoMatch extends Schema.TaggedClass<NoMatch>()("NoMatch", {
  compared: Compared,
  tried: Schema.Array(KeyLabel),
}) {}

export const FailureReason = Schema.Union([
  NoSecret,
  MissingHeader,
  MalformedHeader,
  TimestampOutside,
  NoMatch,
]);
export type FailureReason = typeof FailureReason.Type;

export type ReasonTag = FailureReason["_tag"];

/** Every reason's tag, in the order the table in docs/signatures.md has. */
export const reasonTags: ReadonlyArray<ReasonTag> = [
  "NoSecret",
  "MissingHeader",
  "MalformedHeader",
  "TimestampOutside",
  "NoMatch",
];

/**
 * What a sentence may add about the sender: its name, and what to do
 * about a reason where it has a known trap. A preset is one.
 */
export interface About {
  readonly title: string;
  readonly hints?: Partial<Record<ReasonTag, string>>;
}

/**
 * A span of seconds in words, whole units rounded down: seconds under two
 * minutes, minutes under two hours, hours under two days, else days.
 */
export const duration = (seconds: number): string => {
  const whole = Math.abs(Math.trunc(seconds));
  const units = [
    [86_400, "days"],
    [3_600, "hours"],
    [60, "minutes"],
  ] as const;
  for (const [size, name] of units) {
    if (whole >= 2 * size) {
      return `${Math.floor(whole / size)} ${name}`;
    }
  }
  return whole === 1 ? "1 second" : `${whole} seconds`;
};

const secretWords = (label: KeyLabel): string =>
  label.lastFour === "" ? "the secret" : `the secret ending ${label.lastFour}`;

/** Keys are tried in order, the current secret first. */
const noMatch = (reason: NoMatch): string => {
  const [first, ...others] = reason.tried;
  const named = first === undefined ? "any secret" : secretWords(first);
  const [second] = others;
  const nor =
    second === undefined
      ? ""
      : others.length === 1
        ? `, nor the previous one${second.lastFour === "" ? "" : ` ending ${second.lastFour}`}`
        : `, nor the ${others.length} previous ones`;
  switch (reason.compared) {
    case "signature":
      return `No signature matched ${named}${nor}.`;
    case "token":
      return `The token is not ${named}${nor}.`;
    case "credentials":
      return `The credentials are not ${named}${nor}.`;
  }
};

/** The reason alone, as the table in docs/signatures.md says it. */
const said = (reason: FailureReason, about: About | undefined): string => {
  switch (reason._tag) {
    case "NoSecret":
      return "No signing secret was configured for this check.";
    case "MissingHeader":
      return `No ${reason.header} header. Is this sender ${about === undefined ? "the provider the source names" : about.title}?`;
    case "MalformedHeader":
      return `The ${reason.header} header could not be read as ${about === undefined ? "this scheme" : about.title} writes it: ${reason.problem}.`;
    case "TimestampOutside": {
      const when = reason.differenceSeconds >= 0 ? "before" : "after";
      return `Signed ${duration(reason.differenceSeconds)} ${when} it arrived; ${duration(reason.toleranceSeconds)} allowed.`;
    }
    case "NoMatch":
      return noMatch(reason);
  }
};

/**
 * A failed check as the sentence a person reads: the reason, then what to
 * do about it for this sender, where its preset knows a trap.
 */
export const sentence = (reason: FailureReason, about?: About): string => {
  const hint = about?.hints?.[reason._tag];
  const base = said(reason, about);
  return hint === undefined ? base : `${base} ${hint}`;
};
