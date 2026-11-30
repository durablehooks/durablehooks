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
  "WorkspaceUsageNotFound",
  "EnvironmentUsageNotFound",
]);

const conflicts = new Set(["OperatorAccount", "EnvironmentSlugMismatch"]);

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
  const reason = reasonOf(error);
  // The API words its own refusals, a 503 among them. Anything else, such
  // as a dropped connection or an answer that could not be read, is
  // described in words a person can act on.
  const worded =
    reason !== "unreachable" || Predicate.isTagged(error, "ServiceUnavailable");
  return new Failure({
    reason,
    message:
      worded && wordedByServer(error) ? error.message : fallbacks[reason],
  });
};
