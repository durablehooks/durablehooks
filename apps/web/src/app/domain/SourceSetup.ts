/**
 * A source, as the dashboard tells it (docs/signatures.md, "The
 * dashboard"): how it verifies in words, its secret's state, what needs a
 * person's attention, and the steps that connect its provider, marked
 * done from what the environment can see, as `Local.ts` marks the steps
 * that connect a machine.
 *
 * Everything is read from the sources' overview (`SourcesOverview`), which
 * says how routing verifies a source, its secret's last four, and the
 * day's verdicts. The preset says what its secret is called, what it looks
 * like and where it is found at the provider. A source written out as a
 * pattern has no preset, and is told of in general words.
 *
 * Pure, so every case is a row in a table.
 */
import type { SourceOverview, SourceVerify } from "@durablehooks/api/Sources";
import { titles } from "@durablehooks/signatures/domain/Patterns";
import type { DateTime } from "effect";
import * as Format from "#lib/format";

/** How a source verifies, after its name: `Verifies as Stripe`. */
export const verifyWords = (verify: SourceVerify | null): string =>
  verify === null
    ? "Does not verify"
    : verify.preset === null
      ? `Verifies with ${titles[verify.pattern as keyof typeof titles] ?? verify.pattern}`
      : `Verifies as ${verify.preset.title}`;

/** The mode in words, beside how it verifies. */
export const modeWords = (verify: SourceVerify): string =>
  verify.mode === "enforce"
    ? "Enforce: what fails is held"
    : "Report: what fails is delivered anyway";

/** What its provider is called in a sentence, or the sender in general. */
export const providerOf = (verify: SourceVerify | null): string =>
  verify?.preset?.title ?? "the sender";

/** What its secret is called: the preset's label, else "secret". */
export const secretLabel = (verify: SourceVerify | null): string =>
  verify?.preset?.secret.label ?? "Secret";

/**
 * What needs attention about a source, most pressing first:
 *
 * - `Unsecured`: it verifies and has no secret, so every webhook from it
 *   fails: held, or under `report` delivered as failed.
 * - `Failing`: everything it sent in the last day failed verification.
 * - `Held`: some of its webhooks are held now, waiting to be checked
 *   again.
 */
export type Alert =
  | { readonly _tag: "Unsecured" }
  | { readonly _tag: "Failing"; readonly failed: number }
  | { readonly _tag: "Held"; readonly count: number; readonly more: boolean };

export const alertOf = (source: SourceOverview): Alert | undefined => {
  if (source.verify === null) {
    return undefined;
  }
  if (source.secret === null) {
    return { _tag: "Unsecured" };
  }
  const { counts } = source;
  if (counts.failed > 0 && counts.verified === 0) {
    return { _tag: "Failing", failed: counts.failed };
  }
  if (source.heldNow.count > 0) {
    return {
      _tag: "Held",
      count: source.heldNow.count,
      more: source.heldNow.more,
    };
  }
  return undefined;
};

/** What an alert says, in a sentence that names the source. */
export const alertText = (source: SourceOverview, alert: Alert): string => {
  const verify = source.verify;
  switch (alert._tag) {
    case "Unsecured":
      return verify?.mode === "report"
        ? `${source.name} verifies and has no secret: every webhook from it fails verification, and is delivered anyway.`
        : `${source.name} verifies and has no secret: every webhook from it is held.`;
    case "Failing":
      return `Every webhook from ${source.name} in the last day failed verification (${Format.count(alert.failed)}).${verify?.mode === "enforce" ? " None was delivered." : ""}`;
    case "Held":
      return `${alert.more ? `More than ${alert.count}` : Format.count(alert.count)} ${alert.count === 1 && !alert.more ? "webhook" : "webhooks"} from ${source.name} ${alert.count === 1 && !alert.more ? "is" : "are"} held, waiting to be checked again.`;
  }
};

/** How many are held now, as a count says it: "37", or "100+". */
export const heldCount = (source: SourceOverview): string =>
  `${Format.count(source.heldNow.count)}${source.heldNow.more ? "+" : ""}`;

/**
 * Who set a secret, after when, as the environment labels the caller
 * (`apps/api/src/SetBy.ts`): nothing on a stack with sign-in off, where
 * anyone may; Durablehooks for a destination's secret it made itself; an
 * API key; else a member. Never an identifier, which says nothing to a
 * person reading it.
 */
export const byWhom = (setBy: string): string =>
  setBy === "anyone"
    ? ""
    : setBy === "durablehooks"
      ? " by Durablehooks"
      : setBy.startsWith("key_")
        ? " with an API key"
        : " by a member";

/** Its secret's state, in one line: which, when, and by whom. */
export const secretText = (
  now: DateTime.Utc,
  secret: NonNullable<SourceOverview["secret"]>,
): string =>
  `Ending ${secret.lastFour}, set ${Format.ago(now, secret.setAt)}${byWhom(secret.setBy)}`;

/** Each previous secret still accepted, and until when. */
export const previousText = (
  previous: NonNullable<SourceOverview["secret"]>["previous"][number],
): string =>
  `The previous one ending ${previous.lastFour} is accepted until ${Format.moment(previous.acceptedUntil)}.`;

// The steps.

/** One step of connecting a source's provider. */
export interface Step {
  /** Stable, for a key and a test. */
  readonly id: "address" | "secret" | "verified";
  readonly title: string;
  /** What it does, in a sentence. */
  readonly text: string;
  /** What is true once it is done, said in place of `text`. */
  readonly doneText: string;
  readonly done: boolean;
}

/**
 * The steps that connect a verifying source's provider, in order:
 *
 * 1. The address added at the provider: done once a webhook has come
 *    from the source (in the last day, or ever failed).
 * 2. The secret set: done once it has one.
 * 3. A webhook verified: done once one was, in the last day.
 */
export const steps = (input: {
  readonly source: SourceOverview;
  /** Where its webhooks are sent: ingest, then the source's name. */
  readonly address: string;
  readonly now: DateTime.Utc;
}): ReadonlyArray<Step> => {
  const { source, address, now } = input;
  const verify = source.verify;
  const provider = providerOf(verify);
  const preset = verify?.preset ?? null;
  const label = secretLabel(verify);
  const arrived =
    source.counts.received > 0 ||
    source.lastFailure !== null ||
    source.heldNow.count > 0;
  return [
    {
      id: "address",
      title: `Add this address at ${provider}`,
      text:
        preset === null
          ? `Give the sender this address to send its webhooks to.`
          : `In ${preset.title}, add a webhook endpoint with this address as its URL.`,
      doneText: `Webhooks from ${source.name} are arriving at ${address}.`,
      done: arrived,
    },
    {
      id: "secret",
      title: `Set the ${label.toLowerCase()}`,
      text:
        preset === null
          ? "The secret the sender signs with. It is checked against what the source's scheme can use, and never shown again: only its last four characters."
          : `${preset.title} shows it at ${preset.secret.foundAt}. It looks like ${preset.secret.looksLike}. It is never shown again here: only its last four characters.`,
      doneText:
        source.secret === null
          ? ""
          : `The secret ending ${source.secret.lastFour} is set, since ${Format.ago(now, source.secret.setAt)}.`,
      done: source.secret !== null,
    },
    {
      id: "verified",
      title: "Receive a verified webhook",
      text: `Send one from ${provider}, or a test event below, signed with this source's own secret.`,
      doneText: `${Format.count(source.counts.verified)} verified in the last day.`,
      done: source.counts.verified > 0,
    },
  ];
};

// Its secret, on Connections.

/**
 * What a source's secret is called where it is told apart from a
 * destination's: whose it is, the provider's (`Stripe signing secret`),
 * else plain `Secret` for a source written out as a pattern.
 */
export const ownSecretLabel = (verify: SourceVerify | null): string =>
  verify?.preset === null || verify?.preset === undefined
    ? "Secret"
    : `${verify.preset.title} ${verify.preset.secret.label.toLowerCase()}`;

/**
 * A source's secret in its row on Connections:
 *
 * - `Unchecked`: it does not verify, so it has no use for one.
 * - `Set`: the one its webhooks are checked with, by its last four.
 * - `Missing`: it verifies and has none, so every webhook fails, which
 *   the mode decides the fate of: held under `enforce`, delivered
 *   anyway under `report`.
 */
export type SecretState =
  | { readonly _tag: "Unchecked"; readonly text: string }
  | {
      readonly _tag: "Set";
      readonly label: string;
      readonly lastFour: string;
      readonly setAt: DateTime.Utc;
    }
  | {
      readonly _tag: "Missing";
      readonly mode: SourceVerify["mode"];
      readonly text: string;
    };

export const secretState = (source: SourceOverview): SecretState => {
  const verify = source.verify;
  if (verify === null) {
    return { _tag: "Unchecked", text: "Not checked: delivered as it arrives" };
  }
  if (source.secret === null) {
    return {
      _tag: "Missing",
      mode: verify.mode,
      text:
        verify.mode === "report"
          ? "No secret yet: every webhook fails, and is delivered anyway"
          : "No secret yet: every webhook is held",
    };
  }
  return {
    _tag: "Set",
    label: ownSecretLabel(verify),
    lastFour: source.secret.lastFour,
    setAt: source.secret.setAt,
  };
};

/**
 * How a source verifies, in the few words the map at the top of
 * Connections gives it: the mode only when it is not the usual one.
 */
export const mapCaption = (verify: SourceVerify | null): string =>
  verify === null
    ? "Not verified"
    : verify.mode === "report"
      ? `${verifyWords(verify)}, report only`
      : verifyWords(verify);

// How it stands, in a word, and what puts it right.

/**
 * What puts a source right, where a table or the map offers it:
 *
 * - `verify`: it does not verify; its screen says what to add.
 * - `secret`: it verifies and has no secret; its screen sets one.
 * - `open`: its webhooks fail, or some are held; its screen says why.
 * - `route`: routing does not name it; Connections says what to add.
 */
export type Fix = "verify" | "secret" | "open" | "route";

/**
 * A source's standing, as the Overview's and Connections' tables say it:
 * a dot's tone, a word or two, and what puts it right, if anything does.
 * Read off `alertOf`, so a source that needs a person says so everywhere
 * alike.
 */
export interface Standing {
  readonly tone: "success" | "destructive" | "none";
  readonly label: string;
  readonly fix: Fix | null;
}

export const standing = (source: SourceOverview): Standing => {
  if (!source.inRouting) {
    return { tone: "none", label: "Not in routing", fix: "route" };
  }
  if (source.verify === null) {
    return { tone: "none", label: "Not verified", fix: "verify" };
  }
  const alert = alertOf(source);
  switch (alert?._tag) {
    case undefined:
      return { tone: "success", label: "Verified", fix: null };
    case "Unsecured":
      return { tone: "destructive", label: "No secret", fix: "secret" };
    case "Failing":
      return { tone: "destructive", label: "Failing", fix: "open" };
    case "Held":
      return {
        tone: "destructive",
        label: `Held ${Format.capped(alert)}`,
        fix: "open",
      };
  }
};

/**
 * A fix in words: short where a line has little room (the Overview, the
 * map), whole where it has a column of its own.
 */
export const fixWords = (fix: Fix, room: "short" | "whole"): string => {
  switch (fix) {
    case "verify":
      return room === "short" ? "Set up" : "Set up verification";
    case "secret":
      return "Set its secret";
    case "open":
      return "Open";
    case "route":
      return "Add to config";
  }
};
