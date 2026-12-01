/**
 * What a check found: the facts of something wrong, or about to be, that
 * the notifier's scheduled checks look for (docs/notices.md, "The
 * checks"). Each kind is a `Schema.TaggedClass`, and `Found` is their
 * union; a `Finding` notice (`Notice.ts`) carries one to the alerts
 * channel.
 *
 * A finding is data, as every notice is: identifiers, names, counts and
 * times. Never a webhook's body or headers, a destination, an API key, the
 * operators' list itself, or a usage report's message (only why it could
 * not be recorded, as the control plane shows it).
 *
 * Each kind belongs to one `Check`, and has a `key` that says which thing
 * it is about (`storage:<environmentId>`, `canary`). The key is what the
 * cool-down is kept by (`Cooldown.ts`): a finding still true is said again
 * only after its check's cool-down, and a check whose findings are states
 * (the operators' list, the canary) says when one has cleared. A new check
 * is a class here, a name in `Check`, a case in `checkOf` and `keyOf`, a
 * cool-down in `Cooldown.ts` and its words in `Wording.ts`: the kinds
 * already here do not change for it.
 *
 * A workspace is the sign-in system's identifier as plain text, or null
 * for the environments the usage ledger holds no workspace for (every one
 * with sign-in off), which are one group there.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Schema } from "effect";

/** Every check the notifier runs, by name. */
export const Check = Schema.Literals([
  "sign-up-burst",
  "volume-spike",
  "failure-spike",
  "storage",
  "reports-not-recorded",
  "stuck-action",
  "operators",
  "canary",
]);
export type Check = typeof Check.Type;

/** A workspace as the ledger names one, and its name in the directory. */
const workspace = {
  /** Null for the environments no workspace is known for. */
  workspaceId: Schema.NullOr(Schema.NonEmptyString),
  /** Its name, or null when the directory no longer has it (or never did). */
  workspaceName: Schema.NullOr(Schema.String),
};

/** The hour a check counted: from the start of one hour to the next. */
const hour = {
  from: Schema.DateTimeUtc,
  until: Schema.DateTimeUtc,
};

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** Many accounts made in one hour with addresses at one domain. */
export class SignUpBurst extends Schema.TaggedClass<SignUpBurst>()(
  "SignUpBurst",
  {
    /** The part of the address after the `@`, in lower case. */
    domain: Schema.String,
    count: Count,
    ...hour,
  },
) {}

/** A workspace that received many times the webhooks it did the hour before. */
export class VolumeSpike extends Schema.TaggedClass<VolumeSpike>()(
  "VolumeSpike",
  {
    ...workspace,
    requests: Count,
    previousRequests: Count,
    ...hour,
  },
) {}

/**
 * A workspace whose attempts mostly failed in an hour. An attempt failed
 * when it did not deliver its delivery: every attempt, the dispatcher's
 * and a machine's, less the deliveries delivered (each is delivered by
 * exactly one attempt, counted in the same hour).
 */
export class FailureSpike extends Schema.TaggedClass<FailureSpike>()(
  "FailureSpike",
  {
    ...workspace,
    attempts: Count,
    failedAttempts: Count,
    ...hour,
  },
) {}

/** An environment's database near the most a Durable Object may hold. */
export class StorageNearLimit extends Schema.TaggedClass<StorageNearLimit>()(
  "StorageNearLimit",
  {
    environmentId: EnvironmentId,
    /** Its name and slug, or null when the directory does not have it. */
    name: Schema.NullOr(Schema.String),
    slug: Schema.NullOr(Schema.String),
    /** Whether it is a member's local environment. */
    local: Schema.Boolean,
    ...workspace,
    bytes: Count,
    limitBytes: Count,
    /** When the object last reported its size. */
    readAt: Schema.DateTimeUtc,
  },
) {}

/** Why some usage reports could not be recorded, and how many for each reason. */
export const ReasonCount = Schema.Struct({
  reason: Schema.String,
  count: Count,
});
export type ReasonCount = typeof ReasonCount.Type;

/**
 * Usage reports the ledger could not record in an hour (its dead
 * letters). Nothing is lost by one, since the object sends its hours
 * again, but reports that keep failing mean the ledger, and the control
 * plane's numbers, fall behind.
 */
export class ReportsNotRecorded extends Schema.TaggedClass<ReportsNotRecorded>()(
  "ReportsNotRecorded",
  {
    count: Count,
    /** Whether there may be more than `count`: the ledger was read only so far. */
    more: Schema.Boolean,
    /** Most first. */
    reasons: Schema.Array(ReasonCount),
    /** How many environments they came from, where that could be read. */
    environments: Count,
    ...hour,
  },
) {}

/**
 * An operator's action whose end was never written: the log still says it
 * `started` well after it began, so whether it took effect is not known
 * until someone looks. The admin Worker posts `OperatorActed` with
 * `recorded: false` when it could not write the end; this is for an action
 * whose Worker stopped before it could even say that.
 */
export class OperatorActionStuck extends Schema.TaggedClass<OperatorActionStuck>()(
  "OperatorActionStuck",
  {
    entryId: Schema.NonEmptyString,
    operatorEmail: Schema.String,
    /** The action's dotted name, such as `environment.delete`. */
    action: Schema.NonEmptyString,
    /** When it began. */
    startedAt: Schema.DateTimeUtc,
  },
) {}

/**
 * The operators' list could not be read. While it cannot, nobody can use
 * the control plane (each request answers 503), and nobody on it may sign
 * up. Never the list itself, nor why the read failed beyond that it did.
 */
export class OperatorListUnreadable extends Schema.TaggedClass<OperatorListUnreadable>()(
  "OperatorListUnreadable",
  {},
) {}

/**
 * How the canary is down: it answers, but has not checked lately
 * (`silent`), or it could not be read at all, for the reason the control
 * plane gives (`unreachable`, `refused`, `unreadable`, or `unsupported`,
 * which only a run is answered with, listed so every reason has a word).
 * When it last sent is no sign of either: it sends only when someone runs
 * it, so a canary nobody has run is not down.
 */
export const CanaryState = Schema.Literals([
  "silent",
  "unreachable",
  "refused",
  "unreadable",
  "unsupported",
]);
export type CanaryState = typeof CanaryState.Type;

/**
 * The canary itself has stopped, or cannot be read: until it is back, it
 * says nothing about the service. Not the canary finding something wrong
 * with the service: that is the canary's own to say.
 */
export class CanaryDown extends Schema.TaggedClass<CanaryDown>()("CanaryDown", {
  state: CanaryState,
  /** From the report, when it could be read. */
  lastCheckedAt: Schema.NullOr(Schema.DateTimeUtc),
  /**
   * What to do about a canary that could not be read, in the sentence
   * the control plane shows: never its token, its address or its answer.
   */
  message: Schema.NullOr(Schema.String),
}) {}

export const Found = Schema.Union([
  SignUpBurst,
  VolumeSpike,
  FailureSpike,
  StorageNearLimit,
  ReportsNotRecorded,
  OperatorActionStuck,
  OperatorListUnreadable,
  CanaryDown,
]);
export type Found = typeof Found.Type;

/** The check a finding is of. */
export const checkOf = (found: Found): Check => {
  switch (found._tag) {
    case "SignUpBurst":
      return "sign-up-burst";
    case "VolumeSpike":
      return "volume-spike";
    case "FailureSpike":
      return "failure-spike";
    case "StorageNearLimit":
      return "storage";
    case "ReportsNotRecorded":
      return "reports-not-recorded";
    case "OperatorActionStuck":
      return "stuck-action";
    case "OperatorListUnreadable":
      return "operators";
    case "CanaryDown":
      return "canary";
  }
};

/**
 * A workspace in a key: `workspace:` and its identifier, or `none` for the
 * ledger's group of environments with no workspace known. The prefix keeps
 * the two apart: a workspace's identifier may be any text, `none` too.
 */
const workspaceKey = (workspaceId: string | null): string =>
  workspaceId === null ? "none" : `workspace:${workspaceId}`;

/**
 * What a finding is about, as its cool-down is kept: two findings with one
 * key are the same thing still true. A canary silent and then unreadable
 * is one key, the canary being down, said again only after its cool-down.
 */
export const keyOf = (found: Found): string => {
  switch (found._tag) {
    case "SignUpBurst":
      return `sign-up-burst:${found.domain}`;
    case "VolumeSpike":
      return `volume-spike:${workspaceKey(found.workspaceId)}`;
    case "FailureSpike":
      return `failure-spike:${workspaceKey(found.workspaceId)}`;
    case "StorageNearLimit":
      return `storage:${found.environmentId}`;
    case "ReportsNotRecorded":
      return "reports-not-recorded";
    case "OperatorActionStuck":
      return `stuck-action:${found.entryId}`;
    case "OperatorListUnreadable":
      return "operators";
    case "CanaryDown":
      return "canary";
  }
};
