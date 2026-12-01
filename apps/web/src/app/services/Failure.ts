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
  /**
   * The API understood, and said no for a reason of its own: a held
   * request is not replayed, a secret the source cannot use, one secret
   * too many. Its message says why, and what to do.
   */
  "refused",
  /** Nothing answered, or what answered could not be understood. */
  "unreachable",
]);
export type FailureReason = typeof FailureReason.Type;

export class Failure extends Schema.TaggedError<Failure>()("Failure", {
  reason: FailureReason,
  message: Schema.String,
}) {}

/**
 * What the API's refusals of verification mean, in words a person acts
 * on. Most carry no message of their own (they cross from the
 * environment's object as plain data), so the words are written here from
 * what each carries. Never a secret: none carries one.
 */
const refusals: Readonly<Record<string, (error: unknown) => string>> = {
  RequestHeld: (error) =>
    messageOf(error) ??
    "This request failed verification and is held: it is not replayed round the check. Check it again once its source's secret is right.",
  InvalidSecret: (error) =>
    `That secret cannot be used: ${messageOf(error) ?? "the source's scheme cannot make a key of it"}.`,
  TooManySecrets: (error) => {
    const freeAt = Predicate.hasProperty(error, "freeAt")
      ? String(error.freeAt)
      : undefined;
    const max = Predicate.hasProperty(error, "max") ? String(error.max) : "3";
    return `At most ${max} secrets are accepted at once, the current one included, and keeping this one would make one more. Roll without keeping the current one${freeAt === undefined ? "" : `, or wait until ${freeAt.replace("T", " ").replace(/\.\d+Z$|Z$/, " UTC")}, when the oldest ends`}.`;
  },
  TestEventRefused: (error) =>
    messageOf(error) ?? "That test event cannot be sent as it was asked for.",
  EnvironmentPaused: () =>
    "This environment is suspended: it receives nothing, a test event included, until it is resumed.",
  SecretNotFound: () => "There is no secret to remove: none is set.",
  SecretUnreadable: () =>
    "A secret could not be read: set it again. Nothing else was changed.",
  DestinationNotFound: (error) =>
    `Routing has no destination${Predicate.hasProperty(error, "name") ? ` called ${String(error.name)}` : ""}. It may have been taken out since this page was read.`,
  PayloadTooLarge: () => "The body is larger than a webhook may be.",
  InvalidSearch: (error) => messageOf(error) ?? "That search cannot be read.",
  InvalidField: (error) =>
    messageOf(error) ?? "That path cannot be read from a body.",
  InvalidWebhookUrl: (error) =>
    Predicate.hasProperty(error, "reason") && typeof error.reason === "string"
      ? error.reason
      : "That address cannot be posted to.",
  MailNotOffered: (error) =>
    messageOf(error) ?? "Alerts by mail are not offered here.",
  NothingToAlert: () =>
    "Nobody is told yet: turn on mail or set a webhook first.",
  InvalidSavedView: (error) =>
    messageOf(error) ?? "A view cannot be saved with that name.",
  TooManySavedViews: (error) =>
    messageOf(error) ??
    "You have as many saved views here as you may. Remove one to save another.",
};

const messageOf = (error: unknown): string | undefined =>
  Predicate.hasProperty(error, "message") &&
  typeof error.message === "string" &&
  error.message !== ""
    ? error.message
    : undefined;

const refusalOf = (error: unknown) =>
  Predicate.hasProperty(error, "_tag") && typeof error._tag === "string"
    ? refusals[error._tag]
    : undefined;

const reasonOf = (error: unknown): FailureReason => {
  if (refusalOf(error) !== undefined) return "refused";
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
    Predicate.isTagged(error, "IssueNotFound") ||
    Predicate.isTagged(error, "ApiKeyNotFound") ||
    Predicate.isTagged(error, "InvitationNotFound") ||
    Predicate.isTagged(error, "SavedViewNotFound")
  ) {
    return "not-found";
  }
  return "unreachable";
};

const fallbacks: Readonly<Record<FailureReason, string>> = {
  "signed-out": "Your session has ended. Sign in again.",
  forbidden: "You do not have access to this.",
  "not-found": "This does not exist in this environment.",
  refused: "Durablehooks refused this.",
  unreachable: "Durablehooks could not be reached. Try again.",
};

/** Any error of the API client, as a `Failure`. */
export const from = (error: unknown): Failure => {
  const reason = reasonOf(error);
  const refusal = refusalOf(error);
  if (refusal !== undefined) {
    return new Failure({ reason, message: refusal(error) });
  }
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
