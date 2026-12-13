/**
 * What `dh` says when a command fails in a way the person can act on: one
 * table, from each typed error to a message on stderr and exit code 1.
 *
 * `handled` takes exactly the errors the commands can fail with, so a new
 * one that is not given a message here does not compile. A defect is not
 * here: it is a bug, and the runtime prints it whole.
 *
 * `SchemaError` reaching here means the API's answer did not decode, which
 * happens when this `dh` and the API speak different versions of the
 * contract: what `dh` encodes itself never fails as an error
 * (`Dh.printJson`).
 */
import type { ServiceUnavailable, Unauthorized } from "@durablehooks/api/Api";
import type { DeliveryNotFound } from "@durablehooks/delivery/application/DeliveryNotFound";
import type { DeliverySending } from "@durablehooks/delivery/application/DeliverySending";
import type { DeliverySettled } from "@durablehooks/delivery/application/DeliverySettled";
import type { IssueNotFound } from "@durablehooks/delivery/application/IssueNotFound";
import type { RequestHeld } from "@durablehooks/delivery/application/RequestHeld";
import type { ReplayStale } from "@durablehooks/delivery/application/ReplayStale";
import type { DestinationMoved } from "@durablehooks/delivery/application/DestinationMoved";
import type { RequestUnverified } from "@durablehooks/delivery/application/RequestUnverified";
import type { RequestNotFound } from "@durablehooks/delivery/application/RequestNotFound";
import type { Forbidden } from "@durablehooks/tenancy/application/Access";
import type { ApiKeyNotFound } from "@durablehooks/tenancy/application/ApiKeys";
import type { DestinationNotFound } from "@durablehooks/routing/application/DestinationNotFound";
import type { InvalidConnection } from "@durablehooks/api/Connections";
import type { SetupError } from "@durablehooks/api/Providers";
import type { SourceExists } from "@durablehooks/routing/application/SourceExists";
import type { DestinationExists } from "@durablehooks/routing/application/DestinationExists";
import type { InvalidDestination } from "@durablehooks/routing/application/InvalidDestination";
import type { SecretUnreadable } from "@durablehooks/signatures/application/Cipher";
import type { InvalidVerify } from "@durablehooks/signatures/application/InvalidVerify";
import type { InvalidField } from "@durablehooks/api/RequestFields";
import type { InvalidSearch } from "@durablehooks/api/RequestSearch";
import type { TestEventRefused } from "@durablehooks/signatures/application/TestEventRefused";
import type { EnvironmentPaused } from "@durablehooks/delivery/application/EnvironmentPaused";
import type { PayloadTooLarge } from "@durablehooks/delivery/application/Requests";
import type { SecretNotFound } from "@durablehooks/signatures/application/SecretNotFound";
import type { TooManySecrets } from "@durablehooks/signatures/application/TooManySecrets";
import type { InvalidSecret } from "@durablehooks/signatures/domain/Pattern";
import type { NothingToAlert } from "@durablehooks/alerts/application/NothingToAlert";
import type { InvalidWebhookUrl } from "@durablehooks/alerts/domain/WebhookUrl";
import type { MailNotOffered } from "@durablehooks/api/Alerts";
import type { PlanLimitReached } from "@durablehooks/api/Billing";
import { Console, Effect, type Schema } from "effect";
import type { CliError } from "effect/cli";
import type { HttpClientError } from "effect/http";
import type { ConfigFileError } from "./ConfigFile.ts";
import type { CredentialsUnreadable } from "./Credentials.ts";
import type { SignInError } from "./DeviceSignIn.ts";
import { localStack, type SessionEnded } from "./Dh.ts";
import type { CheckAgainUsage } from "./CheckAgain.ts";
import type { ReplayUsage } from "./Replay.ts";
import { printable } from "./Printable.ts";
import type { TooManyRequests } from "@durablehooks/api/Api";
import type { BillingConflict } from "@durablehooks/api/Billing";
import type {
  InvitationNotFound,
  AddressNotConfirmed,
  AlreadyMember,
  InvitationNotPending,
} from "@durablehooks/tenancy/application/Invitations";
import type { InvitedRecently } from "@durablehooks/tenancy/application/InvitationMails";
import type {
  AddressNotInvitable,
  InvitedMeanwhile,
} from "@durablehooks/tenancy/application/InvitationRepository";
import type { MailOff } from "@durablehooks/tenancy/application/SignUpAllowlist";
import type {
  InvalidSavedView,
  TooManySavedViews,
  SavedViewNotFound,
} from "@durablehooks/tenancy/domain/SavedView";
import type { AttemptNotFound } from "@durablehooks/delivery/application/AttemptNotFound";
import type { CommandProblem } from "./CommandResult.ts";
import type { TriggerUsage } from "./Trigger.ts";
import type { SecretsUsage } from "./Secrets.ts";
import {
  type AlertsUsage,
  invalidWebhook,
  nothingToAlert,
} from "./AlertsFormat.ts";
import type { IngestRefused, IngestUnreachable, SendUsage } from "./Send.ts";
import type { SelectionUnclear, WorkspaceUnclear } from "./Selection.ts";
import type { VerifyUsage } from "./Verify.ts";
import * as Target from "./Target.ts";

/** What a replay of a held request is answered with. */
export const heldNotReplayed = (id: string): string =>
  `${id} is held (failed verification) and cannot be replayed. Fix the secret, then check again: dh requests verify ${id}`;

/**
 * What a routing refused for a destination's URL is answered with: where,
 * as the config file spells it, then why, which says how to reach an
 * address the cloud does not send to.
 */
export const destinationRefused = (
  error: Pick<InvalidDestination, "destination" | "field" | "message" | "kind">,
): string =>
  error.kind === "this-machine"
    ? "Durablehooks cannot reach localhost from the cloud. Use your local environment, add --listen to dh connect and run dh listen, or supply a public URL."
    : `Routing refused (unchanged):\ndestinations.${error.destination}.${error.field}: ${error.message}`;

/**
 * What a refusal for the workspace's plan is answered with: the API's own
 * words, after what was left as it was when it was routing.
 */
export const planLimitReached = (
  error: Pick<PlanLimitReached, "limit" | "message">,
): string =>
  error.limit === "retries"
    ? `Routing refused (unchanged):\n${error.message}`
    : error.message;

/** Prints a message for a failure the user can act on, and exits 1. */
export const exitWith = (message: string) =>
  Console.error(message).pipe(
    Effect.andThen(Effect.sync(() => void (process.exitCode = 1))),
  );

/** Every error a command fails with that is the person's to act on. */
export type Failure =
  | RequestNotFound
  | RequestHeld
  | RequestUnverified
  | ReplayStale
  | DestinationMoved
  | DeliveryNotFound
  | DeliverySending
  | DeliverySettled
  | IssueNotFound
  | ApiKeyNotFound
  | SecretNotFound
  | DestinationNotFound
  | TooManySecrets
  | InvalidSecret
  | InvalidVerify
  | SetupError
  | SourceExists
  | InvalidConnection
  | DestinationExists
  | InvalidDestination
  | InvalidField
  | InvalidSearch
  | SecretUnreadable
  | SecretsUsage
  | AlertsUsage
  | InvalidWebhookUrl
  | MailNotOffered
  | PlanLimitReached
  | NothingToAlert
  | ConfigFileError
  | ServiceUnavailable
  | Unauthorized
  | SessionEnded
  | Forbidden
  | SignInError
  | Target.TargetUnclear
  | Target.EnvironmentUnselected
  | SelectionUnclear
  | WorkspaceUnclear
  | CredentialsUnreadable
  | SendUsage
  | VerifyUsage
  | ReplayUsage
  | CheckAgainUsage
  | TooManyRequests
  | BillingConflict
  | InvitationNotFound
  | AddressNotConfirmed
  | AlreadyMember
  | InvitationNotPending
  | InvitedRecently
  | AddressNotInvitable
  | InvitedMeanwhile
  | MailOff
  | InvalidSavedView
  | TooManySavedViews
  | SavedViewNotFound
  | AttemptNotFound
  | CommandProblem
  | TriggerUsage
  | TestEventRefused
  | EnvironmentPaused
  | PayloadTooLarge
  | IngestUnreachable
  | IngestRefused
  | HttpClientError.HttpClientError
  | Schema.SchemaError;

/** A cancel refused because the delivery is out on the wire now. */
export const stillSending = (id: string): string =>
  `${id} is being sent. Try again in a moment.`;

/** A cancel refused because the delivery has settled, and what undoes that. */
export const settledAlready = (id: string, status: string): string =>
  `${id} is ${status} already. To send it again: dh deliveries replay ${id}`;

export const versionsDiffer =
  "Unexpected answer from the API; dh is likely out of date. Update dh and try again.";

const nothingAnswered = (error: HttpClientError.HttpClientError) =>
  Effect.flatMap(localStack, (local) => {
    if (error.reason._tag !== "TransportError") {
      return exitWith(error.message);
    }
    const origin = new URL(error.reason.request.url).origin;
    return exitWith(
      Target.isLocal(origin, local.apiUrl)
        ? `Nothing answered at ${origin}.\nStart the local stack (bun run dev), or pass --api-url.`
        : `Nothing answered at ${origin}.\nCheck the address and your connection.`,
    );
  });

/** Says what went wrong for each failure in the table, and exits 1. */
export const handled = <A, R>(
  self: Effect.Effect<A, Failure | CliError.CliError, R>,
) =>
  self.pipe(
    Effect.catchTags({
      RequestNotFound: (error) =>
        exitWith(`No request ${error.id} in this environment.`),
      RequestHeld: (error) => exitWith(heldNotReplayed(error.id)),
      RequestUnverified: (error) => exitWith(printable(error.message)),
      ReplayStale: (error) => exitWith(printable(error.message)),
      DestinationMoved: (error) => exitWith(printable(error.message)),
      DeliveryNotFound: (error) =>
        exitWith(`No delivery ${error.id} in this environment.`),
      DeliverySending: (error) => exitWith(stillSending(error.id)),
      DeliverySettled: (error) =>
        exitWith(settledAlready(error.id, error.status)),
      IssueNotFound: (error) =>
        exitWith(`No issue ${error.id} in this environment.`),
      ApiKeyNotFound: (error) =>
        exitWith(`No API key ${error.id} in this environment.`),
      SecretNotFound: (error) => exitWith(`${error.name} has no secret set.`),
      DestinationNotFound: (error) =>
        exitWith(
          `No destination ${error.name} in routing. Add it to the config file, then dh apply`,
        ),
      TooManySecrets: (error) =>
        exitWith(
          `${error.name} already has ${error.max} secrets. Roll without --keep, or wait until ${error.freeAt}.`,
        ),
      // Its message names what the source's scheme expects, never the
      // secret.
      InvalidSecret: (error) =>
        exitWith(`Secret refused; nothing set: ${error.message}`),
      InvalidVerify: (error) =>
        exitWith(
          `Routing refused (unchanged): source ${error.source} has a verify that cannot be read.\n${error.message}`,
        ),
      SetupError: (error) => exitWith(error.message),
      InvalidConnection: (error) => exitWith(error.message),
      SourceExists: (error) => exitWith(error.message),
      // The server message can include a destination's private URL.
      DestinationExists: (error) =>
        exitWith(
          `Destination ${error.name} already uses a different URL or delivery method. Choose another name with --destination, or reuse the existing destination by omitting --url and --listen.`,
        ),
      InvalidDestination: (error) => exitWith(destinationRefused(error)),
      InvalidField: (error) => exitWith(error.message),
      InvalidSearch: (error) => exitWith(error.message),
      SecretUnreadable: (error) =>
        exitWith(
          error.kind === "source"
            ? `${error.name}'s secret could not be decrypted. Set it again: dh secrets set ${error.name}`
            : `${error.name}'s signing secret could not be decrypted. Roll it: dh secrets roll --destination ${error.name}`,
        ),
      SecretsUsage: (error) => exitWith(error.message),
      AlertsUsage: (error) => exitWith(error.message),
      InvalidWebhookUrl: (error) => exitWith(invalidWebhook(error.reason)),
      MailNotOffered: (error) =>
        exitWith(`Mail not turned on: ${error.message}`),
      NothingToAlert: () => exitWith(nothingToAlert),
      PlanLimitReached: (error) => exitWith(planLimitReached(error)),
      ConfigFileError: (error) => exitWith(`${error.path}\n${error.message}`),
      ServiceUnavailable: (error) => exitWith(error.message),
      Unauthorized: (error) =>
        exitWith(`${error.message}\nLog in (dh login), or pass --api-key.`),
      SessionEnded: (error) => exitWith(error.message),
      Forbidden: (error) => exitWith(error.message),
      SignInError: (error) => exitWith(error.message),
      TargetUnclear: (error) => exitWith(error.message),
      EnvironmentUnselected: (error) => exitWith(error.message),
      SelectionUnclear: (error) => exitWith(error.message),
      WorkspaceUnclear: (error) => exitWith(error.message),
      CredentialsUnreadable: (error) => exitWith(error.message),
      SendUsage: (error) => exitWith(error.message),
      VerifyUsage: (error) => exitWith(error.message),
      ReplayUsage: (error) => exitWith(error.message),
      CheckAgainUsage: (error) => exitWith(error.message),
      TooManyRequests: (error) => exitWith(printable(error.message)),
      BillingConflict: (error) => exitWith(printable(error.message)),
      InvitationNotFound: (error) => exitWith(printable(error.message)),
      AddressNotConfirmed: (error) => exitWith(printable(error.message)),
      AlreadyMember: (error) => exitWith(printable(error.message)),
      InvitationNotPending: (error) => exitWith(printable(error.message)),
      InvitedRecently: (error) => exitWith(printable(error.message)),
      AddressNotInvitable: (error) => exitWith(printable(error.message)),
      InvitedMeanwhile: (error) => exitWith(printable(error.message)),
      MailOff: (error) => exitWith(printable(error.message)),
      InvalidSavedView: (error) => exitWith(printable(error.message)),
      TooManySavedViews: (error) => exitWith(printable(error.message)),
      SavedViewNotFound: () =>
        exitWith("No saved view with that ID in this environment."),
      AttemptNotFound: () =>
        exitWith("No attempt with that ID on this delivery."),
      CommandProblem: (error) => exitWith(error.message),
      TriggerUsage: (error) => exitWith(error.message),
      TestEventRefused: (error) => exitWith(`Not sent: ${error.message}`),
      EnvironmentPaused: () =>
        exitWith("This environment is suspended; it accepts no webhooks."),
      PayloadTooLarge: (error) =>
        exitWith(
          `Body too large: ${error.size} bytes (max ${error.limit}). Not sent.`,
        ),
      IngestUnreachable: (error) => exitWith(error.message),
      IngestRefused: (error) => exitWith(error.message),
      HttpClientError: nothingAnswered,
      SchemaError: (error) =>
        exitWith(`${versionsDiffer}\n\nWhat did not match:\n${error.message}`),
    }),
  );
