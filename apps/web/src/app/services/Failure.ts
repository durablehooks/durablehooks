/**
 * The one way a read or a write of the dashboard's can fail, as a screen
 * needs to know it: who was refused, what was missing, or that nothing
 * answered. Every query and command reports its failures as this, so every
 * screen can say what happened in the same words.
 */
import { Predicate, Schema } from "effect";

export const FailureReason = Schema.Literals([
  /** There is no session, or it has ended. */
  "signed-out",
  /** The person is signed in and may not do this. */
  "forbidden",
  /** The thing asked for does not exist here. */
  "not-found",
  /** Nothing answered, or what answered could not be understood. */
  "unreachable",
]);
export type FailureReason = typeof FailureReason.Type;

export class Failure extends Schema.TaggedError<Failure>()("Failure", {
  reason: FailureReason,
  message: Schema.String,
}) {}

const reasonOf = (error: unknown): FailureReason => {
  if (Predicate.isTagged(error, "Unauthorized")) return "signed-out";
  if (
    Predicate.isTagged(error, "Forbidden") ||
    Predicate.isTagged(error, "AddressNotConfirmed")
  ) {
    return "forbidden";
  }
  if (
    Predicate.isTagged(error, "RequestNotFound") ||
    Predicate.isTagged(error, "DeliveryNotFound") ||
    Predicate.isTagged(error, "ApiKeyNotFound") ||
    Predicate.isTagged(error, "InvitationNotFound")
  ) {
    return "not-found";
  }
  return "unreachable";
};

const fallbacks: Readonly<Record<FailureReason, string>> = {
  "signed-out": "Your session has ended. Sign in again.",
  forbidden: "You do not have access to this.",
  "not-found": "This does not exist in this environment.",
  unreachable: "Durablehooks could not be reached. Try again.",
};

/** Any error of the API client, as a `Failure`. */
export const from = (error: unknown): Failure => {
  const reason = reasonOf(error);
  return new Failure({
    reason,
    // The API words its own refusals. Anything else, such as a dropped
    // connection, is described in words a person can act on.
    message:
      reason !== "unreachable" &&
      Predicate.hasProperty(error, "message") &&
      typeof error.message === "string" &&
      error.message !== ""
        ? error.message
        : fallbacks[reason],
  });
};
