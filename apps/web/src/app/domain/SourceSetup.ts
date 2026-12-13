/**
 * A source, as the dashboard tells it (docs/signatures.md, "The
 * dashboard"): how it verifies in words, its secret's state, what needs a
 * person's attention, and the steps that connect its provider, marked
 * done from what the environment can see, as `Local.ts` marks the steps
 * that connect a machine.
 *
 * Everything is read from the sources' overview (`SourcesOverview`), which
 * says how routing verifies a source, its secret's last four, and the
 * day's verdicts, and from its newest requests. The preset says what its
 * secret is called, what it looks like, where it is found at the provider
 * and where the address goes there. A source written out as a pattern has
 * no preset, and is told of in general words.
 *
 * A test event is signed by Durablehooks with the source's own secret, so
 * it passes whatever the provider was given: it never marks a step done.
 * The overview's counts include test events, so the steps are read from
 * the newest requests, where each says whether it is one.
 *
 * Pure, so every case is a row in a table.
 */
import type { SourceOverview, SourceVerify } from "@durablehooks/api/Sources";
import type { RequestListEntry } from "@durablehooks/api/Verdicts";
import { titles } from "@durablehooks/signatures/domain/Patterns";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import { DateTime, Schema } from "effect";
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
  // A rejection that preceded setup is still held. It says nothing about
  // whether requests can verify with the secret the person just entered.
  const beforeSetup =
    source.lastFailure !== null &&
    DateTime.toEpochMillis(source.lastFailure.at) <
      DateTime.toEpochMillis(source.secret.setAt);
  if (counts.failed > 0 && counts.verified === 0 && !beforeSetup) {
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

/**
 * What an alert says under a title that names the source ("stripe has no
 * secret"): what becomes of its webhooks, as a line of facts.
 */
export const alertText = (source: SourceOverview, alert: Alert): string => {
  const verify = source.verify;
  switch (alert._tag) {
    case "Unsecured":
      return verify?.mode === "report"
        ? "Every webhook fails verification and is delivered anyway"
        : "Every webhook is held";
    case "Failing":
      return [
        `${Format.count(alert.failed)} failed in the last day`,
        "none verified",
        verify?.mode === "enforce" ? "held" : "delivered anyway",
      ].join(" · ");
    case "Held":
      return `${Format.capped(alert)} held`;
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
  `Previous ending ${previous.lastFour}, accepted until ${Format.moment(previous.acceptedUntil)}`;

// The steps.

/**
 * The newest of a source's requests that its sender sent: the first that
 * is not a test event, of the newest first.
 */
export const fromSender = (
  recent: ReadonlyArray<RequestListEntry>,
): RequestListEntry | undefined => recent.find((request) => !request.test);

/**
 * One step of connecting a source's provider: an imperative title, and
 * whether it is done. What an open step needs (the address and where it
 * goes, the secret's form) is drawn under its title.
 */
export interface Step {
  /** Stable, for a key and a test. */
  readonly id: "address" | "secret" | "verified";
  readonly title: string;
  readonly done: boolean;
}

/**
 * The steps that connect a verifying source's provider, in order, from
 * the source and its newest requests (newest first):
 *
 * 1. The address added at the provider: done once a webhook its sender
 *    sent has arrived, whatever its verdict.
 * 2. The secret set: done once it has one.
 * 3. A webhook from its sender verified.
 *
 * A test event marks neither the first nor the last done: it was sent by
 * Durablehooks, and signed with the very secret it is checked with.
 */
export const steps = (
  source: SourceOverview,
  recent: ReadonlyArray<RequestListEntry>,
): ReadonlyArray<Step> => {
  const provider = providerOf(source.verify);
  const sent = recent.filter((request) => !request.test);
  return [
    {
      id: "address",
      title: `Add this address at ${provider}`,
      done: sent.length > 0,
    },
    {
      id: "secret",
      title: `Set the ${secretLabel(source.verify).toLowerCase()}`,
      done: source.secret !== null,
    },
    {
      id: "verified",
      title: `Receive a verified webhook from ${provider}`,
      done: sent.some((request) => request.verification?.status === "verified"),
    },
  ];
};

/**
 * Where a verifying source's setup stands, which decides what leads its
 * screen. Read from the source and the sender's newest requests (newest
 * first, as `SourceEvents` reads them). The day's counts include test
 * events, so they never decide a state; they only tell `Waiting` that
 * something came. Never read from how the person arrived either: a provider
 * connected by sign-in and one set up by hand read alike, since neither
 * the address nor the secret says whether the provider sends to it.
 *
 * - `NeedsSecret`: it has no secret, so every webhook from it fails.
 *   `arrived` says whether the sender has reached the address yet.
 * - `Waiting`: it has a secret and nothing from the sender has verified
 *   with it. `earlier` is the sender's newest, when one came before the
 *   current secret was set (so it says nothing of this one), or was not
 *   checked; `tests` whether test events have come, which never count.
 *   The sender's read leaves test events out (`origin=sender`), so with
 *   nothing from the sender, anything the day received was one.
 * - `Rejected`: the sender's newest arrived with the current secret set
 *   and failed. `verifiedBefore` says whether an older one passed, so a
 *   regression reads apart from a setup never finished.
 * - `Verified`: a webhook from the sender verified. `newest` is the
 *   sender's newest, which is `proven` only when it is that one: one not
 *   checked while the check was off is never called verified.
 */
export type Progress =
  | { readonly _tag: "NeedsSecret"; readonly arrived: boolean }
  | {
      readonly _tag: "Waiting";
      readonly earlier: RequestListEntry | undefined;
      readonly tests: boolean;
    }
  | {
      readonly _tag: "Rejected";
      readonly newest: RequestListEntry;
      readonly verifiedBefore: boolean;
    }
  | {
      readonly _tag: "Verified";
      readonly newest: RequestListEntry;
      readonly proven: boolean;
    };

const isVerified = (request: RequestListEntry): boolean =>
  request.verification?.status === "verified";

export const progress = (
  source: SourceOverview,
  recent: ReadonlyArray<RequestListEntry>,
): Progress => {
  const sent = recent.filter((request) => !request.test);
  const secret = source.secret;
  if (secret === null) return { _tag: "NeedsSecret", arrived: sent.length > 0 };
  const newest = sent[0];
  if (newest === undefined) {
    return {
      _tag: "Waiting",
      earlier: undefined,
      tests:
        recent.some((request) => request.test) || source.counts.received > 0,
    };
  }
  // A rejection before the current secret was set says nothing of it.
  const withThisSecret =
    DateTime.toEpochMillis(newest.receivedAt) >=
    DateTime.toEpochMillis(secret.setAt);
  if (newest.verification?.status === "failed" && withThisSecret) {
    return {
      _tag: "Rejected",
      newest,
      verifiedBefore: sent.slice(1).some(isVerified),
    };
  }
  if (sent.some(isVerified)) {
    return { _tag: "Verified", newest, proven: isVerified(newest) };
  }
  return {
    _tag: "Waiting",
    earlier: newest,
    tests: recent.some((request) => request.test),
  };
};

/**
 * Whether its setup is done, so what only setting it up needs (the
 * secret's form, a test event) folds away: a webhook from the sender
 * verified with the secret in force.
 */
export const setUp = (progress: Progress | undefined): boolean =>
  progress?._tag === "Verified";

/**
 * The checks a person can make at the provider while nothing has come:
 * where its endpoint is kept, that it sends to this address, signs with
 * the secret set here, and sends at all. Said as checks, not as steps to
 * add one: a provider connected by sign-in already has its endpoint, and
 * a second would send everything twice. Where the preset says where each
 * is found, that is the check's detail; for a source written out as a
 * pattern, whose sender is not known, there is none.
 */
export interface SenderCheck {
  /** Stable, for a key and a test. */
  readonly id: "endpoint" | "secret" | "event";
  readonly title: string;
  readonly detail: string | undefined;
}

/**
 * Where the provider lists its endpoints, as a check's detail says it:
 * the preset's `addressAt` up to the control that adds one (`In Polar:
 * Settings, Webhooks`), so a person who has one is sent to look at it,
 * not to add another. `undefined` where `addressWhere` is.
 */
export const endpointsWhere = (
  verify: SourceVerify | null,
): string | undefined => {
  const preset = verify?.preset ?? null;
  if (preset === null || !isPresetName(preset.name)) return undefined;
  const at = Presets.presetOf(preset.name).addressAt;
  if (at === undefined) return undefined;
  const parts = at.split(", ");
  const adds = parts.findIndex((part) => /^(Add|Create)\b/.test(part));
  const listed = (adds <= 0 ? parts : parts.slice(0, adds)).join(", ");
  // A parenthesis the cut left open goes, with what it began.
  const open = listed.indexOf(" (");
  const place =
    open >= 0 && !listed.slice(open).includes(")")
      ? listed.slice(0, open)
      : listed;
  return `In ${preset.title}: ${place}`;
};

export const senderChecks = (
  verify: SourceVerify | null,
  secret: NonNullable<SourceOverview["secret"]>,
): ReadonlyArray<SenderCheck> => {
  const provider = providerOf(verify);
  const named = verify?.preset != null;
  return [
    {
      id: "endpoint",
      title: named
        ? `One endpoint at ${provider} sends to this address`
        : "One endpoint sends to this address",
      detail: endpointsWhere(verify),
    },
    {
      id: "secret",
      title: `Its ${secretLabel(verify).toLowerCase()} ends ${secret.lastFour}`,
      detail: secretTip(verify),
    },
    {
      id: "event",
      title: named
        ? `${provider} has sent an event to it`
        : "An event was sent",
      detail: undefined,
    },
  ];
};

const isPresetName = Schema.is(Presets.PresetName);

/**
 * Where at the provider the address goes, as a line under the address:
 * `In Stripe: Developers, Webhooks, Add destination`. `undefined` where no
 * one place says it: a source written out as a pattern, or a preset for a
 * standard many senders follow.
 */
export const addressWhere = (
  verify: SourceVerify | null,
): string | undefined => {
  const preset = verify?.preset ?? null;
  if (preset === null || !isPresetName(preset.name)) return undefined;
  const at = Presets.presetOf(preset.name).addressAt;
  return at === undefined ? undefined : `In ${preset.title}: ${at}`;
};

/**
 * Where the provider shows a source's secret, as the tooltip beside the
 * secret's field says it, with what it looks like where that is not the
 * field's placeholder already (`whsec_...`). `undefined` for a source
 * written out as a pattern, whose sender is not known.
 */
export const secretTip = (verify: SourceVerify | null): string | undefined => {
  const preset = verify?.preset ?? null;
  if (preset === null) return undefined;
  const { foundAt, looksLike } = preset.secret;
  return looksLike.endsWith("...")
    ? `In ${preset.title}: ${foundAt}`
    : `In ${preset.title}: ${foundAt}; ${looksLike}`;
};

/**
 * The scheme a source verifies with, as the badge beside its name says
 * it: its provider, or its pattern for one written out.
 */
export const schemeTitle = (verify: SourceVerify): string =>
  verify.preset?.title ??
  titles[verify.pattern as keyof typeof titles] ??
  verify.pattern;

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
          ? "Every webhook fails, delivered anyway"
          : "Every webhook held",
    };
  }
  return {
    _tag: "Set",
    label: ownSecretLabel(verify),
    lastFour: source.secret.lastFour,
    setAt: source.secret.setAt,
  };
};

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
  readonly tone: "success" | "destructive" | "warning" | "none";
  readonly label: string;
  readonly fix: Fix | null;
}

export const standing = (source: SourceOverview): Standing => {
  if (!source.inRouting) {
    return { tone: "none", label: "Not connected", fix: "route" };
  }
  if (source.verify === null) {
    return { tone: "none", label: "Not verified", fix: "verify" };
  }
  const alert = alertOf(source);
  switch (alert?._tag) {
    case undefined:
      // These totals include our own test events, so they only tell us
      // which rule is enabled. A provider event is evidence separately.
      return source.verify.mode === "report"
        ? { tone: "none", label: "Report only", fix: null }
        : { tone: "success", label: "Enforced", fix: null };
    case "Unsecured":
      return { tone: "destructive", label: "No secret", fix: "secret" };
    case "Failing":
      return { tone: "destructive", label: "Failing", fix: "open" };
    case "Held":
      return {
        tone: "warning",
        label: `Held ${Format.capped(alert)}`,
        fix: "open",
      };
  }
};

/**
 * Only the detail page knows which requests came from outside the test
 * tool. Until that read completes, keep the configured policy. A failing
 * or held source still needs attention even if it verified once. The
 * sender's newest failing with the current secret is failing, whatever
 * the day's counts (which include test events) say.
 */
export const standingWhileSetUp = (
  standing: Standing,
  progress: Progress | undefined,
): Standing => {
  if (standing.fix !== null || progress === undefined) return standing;
  switch (progress._tag) {
    case "Verified":
      return { tone: "success", label: "Verified", fix: null };
    case "Rejected":
      return { tone: "destructive", label: "Failing", fix: "open" };
    case "NeedsSecret":
    case "Waiting":
      return { tone: "warning", label: "Awaiting verification", fix: null };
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
      return "Set secret";
    case "open":
      return "Open";
    case "route":
      return "Add to config";
  }
};
