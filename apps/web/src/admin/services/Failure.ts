/**
 * The one way a read or a write of the control plane can fail, as a screen
 * needs to know it: signed out, not an operator, missing, refused because
 * of what the thing is, or nothing answered. Every query and command
 * reports its failures as this, so every screen says what happened in the
 * same words.
 *
 * The control plane's errors are its own (`AdminApi`), so this is the
 * dashboard's idea with the admin contract's errors.
 */
import { Predicate, Schema } from "effect";

export const FailureReason = Schema.Literals([
  /** There is no session, or it has ended: 401. */
  "signed-out",
  /** Signed in, and not an operator: 403. */
  "forbidden",
  /** The thing asked for does not exist: 404. */
  "not-found",
  /**
   * What was asked cannot be done to this thing: 409, such as disabling
   * an operator's account, or a slug that does not match.
   */
  "conflict",
  /** A store could not answer (503), or nothing answered at all. */
  "unreachable",
  /**
   * Something answered, and what it said cannot be used: the canary refused
   * the control plane's token, or answered in a form this control plane
   * cannot read. Asking again at once will not help.
   */
  "unreadable",
]);
export type FailureReason = typeof FailureReason.Type;

export class Failure extends Schema.TaggedError<Failure>()("Failure", {
  reason: FailureReason,
  message: Schema.String,
}) {}

const notFound = new Set([
  "AllowedAddressNotFound",
  "PersonNotFound",
  "WorkspaceNotFound",
  "EnvironmentNotFound",
  "ApiKeyNotFound",
  "CanaryEventNotFound",
  "CanaryNotConfigured",
  "WorkspaceUsageNotFound",
  "EnvironmentUsageNotFound",
]);

const conflicts = new Set([
  "OperatorAccount",
  "EnvironmentSlugMismatch",
  /** Channels cannot be chosen with no Slack app's token. */
  "SlackNotSet",
]);

/**
 * Why the canary could not be read, in words an operator can act on. The
 * admin Worker's own message is for its log; these say what to do.
 */
const canaryReasons = {
  unreachable: {
    reason: "unreachable",
    message:
      "The canary did not answer. This says nothing about the service; try again in a moment.",
  },
  refused: {
    reason: "unreadable",
    message:
      "The canary refused the control plane's token. DURABLEHOOKS_CANARY_TOKEN must be the token the canary was deployed with.",
  },
  unreadable: {
    reason: "unreadable",
    message:
      "The canary answered with a report this control plane cannot read. The two are deployed apart, and one may be ahead of the other: deploy the one that is behind.",
  },
  unsupported: {
    reason: "unreadable",
    message:
      "This canary cannot be asked to send from here: it is older than this control plane. Deploy the canary.",
  },
} as const satisfies Record<
  string,
  { readonly reason: FailureReason; readonly message: string }
>;

const isCanaryReason = (
  reason: unknown,
): reason is keyof typeof canaryReasons =>
  typeof reason === "string" && Object.hasOwn(canaryReasons, reason);

const reasonOf = (error: unknown): FailureReason => {
  if (Predicate.isTagged(error, "Unauthorized")) return "signed-out";
  if (Predicate.isTagged(error, "Forbidden")) return "forbidden";
  if (Predicate.hasProperty(error, "_tag") && typeof error._tag === "string") {
    if (notFound.has(error._tag)) return "not-found";
    if (conflicts.has(error._tag)) return "conflict";
  }
  return "unreachable";
};

const fallbacks: Readonly<Record<FailureReason, string>> = {
  "signed-out": "Your session has ended. Sign in again.",
  forbidden: "This account is not an operator.",
  "not-found": "This does not exist, or no longer does.",
  conflict: "This cannot be done to it.",
  unreachable: "The control plane could not be reached. Try again.",
  unreadable: "What answered could not be read.",
};

/** Whether the server worded the error itself. */
const wordedByServer = (
  error: unknown,
): error is { readonly message: string } =>
  Predicate.hasProperty(error, "message") &&
  typeof error.message === "string" &&
  error.message !== "";

/** Any error of the API client, as a `Failure`. */
export const from = (error: unknown): Failure => {
  if (
    Predicate.isTagged(error, "CanaryUnreadable") &&
    Predicate.hasProperty(error, "reason") &&
    isCanaryReason(error.reason)
  ) {
    return new Failure(canaryReasons[error.reason]);
  }
  if (Predicate.isTagged(error, "CanaryNotConfigured")) {
    return new Failure({
      reason: "not-found",
      message: "This deployment has no canary.",
    });
  }
  const reason = reasonOf(error);
  // The API words its own refusals, a 503 among them, and Slack not
  // answering it. Anything else, such as a dropped connection or an answer
  // that could not be read, is described in words a person can act on.
  const worded =
    reason !== "unreachable" ||
    Predicate.isTagged(error, "ServiceUnavailable") ||
    Predicate.isTagged(error, "SlackUnreachable");
  return new Failure({
    reason,
    message:
      worded && wordedByServer(error) ? error.message : fallbacks[reason],
  });
};

/**
 * Why a run did not answer, where that differs from a read: a run that
 * got no answer, or one that could not be read, may have sent something,
 * so it is never said that nothing was.
 */
const runReasons = {
  ...canaryReasons,
  unreachable: {
    reason: "unreachable",
    message:
      "The canary did not answer, so whether it sent anything is not known: its events will show what it did. This says nothing about the service.",
  },
  unreadable: {
    reason: "unreadable",
    message:
      "The canary's answer is not one this control plane can read, so whether it sent anything is not known: its events will show what it did. The two are deployed apart: deploy the one that is behind.",
  },
} as const satisfies Record<
  string,
  { readonly reason: FailureReason; readonly message: string }
>;

/**
 * An error of asking the canary to run, as a `Failure`. The canary's own
 * refusals (a scenario it does not have, a run it could send nothing of)
 * are said in its own sentence, as the texts of its report are.
 */
export const fromRun = (error: unknown): Failure => {
  if (
    Predicate.isTagged(error, "CanaryUnreadable") &&
    Predicate.hasProperty(error, "reason") &&
    isCanaryReason(error.reason)
  ) {
    return new Failure(runReasons[error.reason]);
  }
  if (
    (Predicate.isTagged(error, "CanaryUnknownScenario") ||
      Predicate.isTagged(error, "CanaryCannotSend")) &&
    wordedByServer(error)
  ) {
    return new Failure({
      reason: Predicate.isTagged(error, "CanaryUnknownScenario")
        ? "not-found"
        : "unreachable",
      message: error.message,
    });
  }
  return from(error);
};
