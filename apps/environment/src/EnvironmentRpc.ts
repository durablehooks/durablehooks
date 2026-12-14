/**
 * The environment object's calls, and what crosses with them: the Schemas
 * of each argument and result as they travel (`*Wire`), `EnvironmentGone`,
 * and `EnvironmentRpc`, the calls themselves. `Environment.ts` names the
 * object and the errors its calls can fail with; this is apart from it so
 * that the object's own code (`EnvironmentCore.ts`) needs nothing of
 * Cloudflare to speak it.
 *
 * Values cross the boundary between a Worker and the object as plain data,
 * and class instances do not survive it. So every result, and every argument
 * that is more than strings and bytes, is the JSON form of its Schema, and
 * the other side decodes it back.
 *
 * An environment that was deleted keeps an object that holds nothing but a
 * marker saying so (`EnvironmentCore.ts`), and every call to it fails with
 * `EnvironmentGone`, forever.
 *
 * Secrets cross as text in the clear, in the calls that set or answer one
 * (`SetSourceSecretWire`, `RevealedSecretWire`): the boundary is between
 * two of our own Workers, and nothing on it logs or traces a call's
 * arguments or result. The API Worker wraps each in `Redacted` on its side.
 * The secrets keys never cross at all: `secretsKeys` answers their
 * fingerprints, and `resealSecrets` counts.
 *
 * An alert webhook's address is a secret too, and crosses the same way:
 * in the clear when it is set (`SetAlertWebhookWire`) and when the alerter
 * asks for it to post (`AlertWebhookWire`), and on no other call. Every
 * other answer about alerts says its host and last four.
 */
import type { Subscription } from "@durablehooks/routing/domain/RoutingDefinition";
import type {
  EventConflict,
  Publication,
} from "@durablehooks/routing/domain/Publication";
import {
  AlertsKeyUnavailable,
  WebhookUnreadable,
} from "@durablehooks/alerts/application/Cipher";
import { NothingToAlert } from "@durablehooks/alerts/application/NothingToAlert";
import {
  AlertSettings,
  Channel,
} from "@durablehooks/alerts/domain/AlertSettings";
import { InvalidWebhookUrl } from "@durablehooks/alerts/domain/WebhookUrl";
import { Presence } from "@durablehooks/api/Presence";
import { SourcesOverview } from "@durablehooks/api/Sources";
import { Activity } from "@durablehooks/delivery/application/Activity";
import { AttemptDetail } from "@durablehooks/delivery/application/AttemptDetail";
import { AttemptNotFound } from "@durablehooks/delivery/application/AttemptNotFound";
import { DeliveryDetail } from "@durablehooks/delivery/application/DeliveryDetail";
import { DeliveryNotFound } from "@durablehooks/delivery/application/DeliveryNotFound";
import {
  CountDeliveriesQuery,
  DeliveryCount,
} from "@durablehooks/delivery/application/DeliveryCount";
import {
  DeliveryPage,
  ListDeliveriesQuery,
} from "@durablehooks/delivery/application/DeliveryPage";
import { DispatchJob } from "@durablehooks/delivery/application/DispatchJob";
import { IssueNotFound } from "@durablehooks/delivery/application/IssueNotFound";
import {
  IssuePage,
  ListIssuesQuery,
} from "@durablehooks/delivery/application/IssuePage";
import { RecordAttemptInput } from "@durablehooks/delivery/application/RecordAttemptInput";
import {
  ReplayDeliveriesQuery,
  ReplayedBatch,
} from "@durablehooks/delivery/application/ReplayedBatch";
import { EnvironmentPaused } from "@durablehooks/delivery/application/EnvironmentPaused";
import { AllowanceReached } from "@durablehooks/delivery/application/AllowanceReached";
import { HeldNotKept } from "@durablehooks/delivery/application/HeldNotKept";
import {
  CheckAgainQuery,
  CheckedAgain,
  CheckedAgainBatch,
} from "@durablehooks/delivery/application/CheckedAgain";
import {
  type IncomingRequest,
  PayloadTooLarge,
  Received,
} from "@durablehooks/delivery/application/Requests";
import {
  ListRequestsQuery,
  RequestPage,
} from "@durablehooks/delivery/application/RequestPage";
import { RequestHeld } from "@durablehooks/delivery/application/RequestHeld";
import { DeliverySending } from "@durablehooks/delivery/application/DeliverySending";
import { DeliverySettled } from "@durablehooks/delivery/application/DeliverySettled";
import { RequestNotFound } from "@durablehooks/delivery/application/RequestNotFound";
import { SigningUnavailable } from "@durablehooks/delivery/application/SigningUnavailable";
import type { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import { Delivery } from "@durablehooks/delivery/domain/Delivery";
import { ClaimId } from "@durablehooks/delivery/domain/ClaimId";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { Issue } from "@durablehooks/delivery/domain/Issue";
import type { IssueId } from "@durablehooks/delivery/domain/IssueId";
import {
  Headers,
  ReceivedRequest,
} from "@durablehooks/delivery/domain/ReceivedRequest";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { RequestTimeline } from "@durablehooks/delivery/domain/RequestTimeline";
import type { Window } from "@durablehooks/delivery/domain/Stats";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { RoutingWrite } from "@durablehooks/routing/domain/RoutingWrite";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { SourceExists } from "@durablehooks/routing/application/SourceExists";
import { DestinationExists } from "@durablehooks/routing/application/DestinationExists";
import { DestinationNotFound } from "@durablehooks/routing/application/DestinationNotFound";
import { ConnectedRouting } from "@durablehooks/routing/application/Routing";
import { RoutingAhead } from "@durablehooks/routing/application/RoutingAhead";
import { PresetName } from "@durablehooks/signatures/domain/Presets";
import { ConnectRequest } from "@durablehooks/routing/domain/Connect";
import {
  SecretsKeyUnavailable,
  SecretUnreadable,
} from "@durablehooks/signatures/application/Cipher";
import { InvalidVerify } from "@durablehooks/signatures/application/InvalidVerify";
import { TestEventRefused } from "@durablehooks/signatures/application/TestEventRefused";
import { Fault } from "@durablehooks/signatures/domain/Fault";
import { SecretNotFound } from "@durablehooks/signatures/application/SecretNotFound";
import { TooManySecrets } from "@durablehooks/signatures/application/TooManySecrets";
import { InvalidSecret } from "@durablehooks/signatures/domain/Pattern";
import { KeepPreviousSeconds } from "@durablehooks/signatures/domain/Rolling";
import { SecretRecord } from "@durablehooks/signatures/domain/SecretRecord";
import { SecretSummary } from "@durablehooks/signatures/domain/SecretSummary";
import { MeterHour } from "@durablehooks/usage/domain/MeterHour";
import { SettledHour } from "@durablehooks/usage/domain/SettledHour";
import { UsageReport } from "@durablehooks/usage/domain/UsageReport";
import type { RuntimeContext } from "alchemy";
import type { TermsWire } from "./Terms.ts";
import { Saved } from "@durablehooks/api/Sandbox";
import { type Effect, Schema } from "effect";

/** Trusted dispatcher metadata, separate from the public event payload. */
export const RouteOrigin = Schema.Struct({
  parent: RequestId,
  deliveryId: DeliveryId,
  claimId: ClaimId,
  queuedVersion: Schema.Int,
  queuedSubscribers: Schema.Array(Schema.String),
  approval: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  ),
  version: Schema.Int,
});
export const ReceivedWire = Schema.toCodecJson(Received);
export const RequestWire = Schema.toCodecJson(ReceivedRequest);
export const RequestPageWire = Schema.toCodecJson(RequestPage);
export const RequestsQueryWire = Schema.toCodecJson(ListRequestsQuery);
export const DeliveriesQueryWire = Schema.toCodecJson(ListDeliveriesQuery);
export const DeliveryDetailsWire = Schema.toCodecJson(
  Schema.Array(DeliveryDetail),
);
export const CountQueryWire = Schema.toCodecJson(CountDeliveriesQuery);
export const DeliveryCountWire = Schema.toCodecJson(DeliveryCount);
export const ActivityWire = Schema.toCodecJson(Activity);
export const DeliveryWire = Schema.toCodecJson(Delivery);
export const DeliveryPageWire = Schema.toCodecJson(DeliveryPage);
export const DeliveryDetailWire = Schema.toCodecJson(DeliveryDetail);
export const DispatchJobWire = Schema.toCodecJson(DispatchJob);
export const RecordAttemptWire = Schema.toCodecJson(RecordAttemptInput);
export const RoutingWriteWire = Schema.toCodecJson(RoutingWrite);
export const RoutingDefinitionWire = Schema.toCodecJson(RoutingDefinition);
export const ConnectedRoutingWire = Schema.toCodecJson(ConnectedRouting);
export const AppliedRoutingWire = Schema.toCodecJson(AppliedRouting);
/** One source to connect to one destination, and who asked. */
export const ConnectWire = Schema.toCodecJson(
  Schema.Struct({
    ...ConnectRequest.fields,
    verify: Schema.optionalKey(PresetName),
    by: Schema.String,
  }),
);
export const PresenceWire = Schema.toCodecJson(Presence);
export const ReplayQueryWire = Schema.toCodecJson(ReplayDeliveriesQuery);
export const ReplayedBatchWire = Schema.toCodecJson(ReplayedBatch);
export const DeliveriesWire = Schema.toCodecJson(Schema.Array(Delivery));
export const IssuesQueryWire = Schema.toCodecJson(ListIssuesQuery);
export const IssuePageWire = Schema.toCodecJson(IssuePage);
export const IssueWire = Schema.toCodecJson(Issue);
export const PausedSinceWire = Schema.toCodecJson(
  Schema.NullOr(Schema.DateTimeUtc),
);
export const SinceWire = Schema.toCodecJson(Schema.DateTimeUtc);
export const SettledHoursWire = Schema.toCodecJson(Schema.Array(SettledHour));
export const MeterHoursWire = Schema.toCodecJson(Schema.Array(MeterHour));
export const UsageReportsWire = Schema.toCodecJson(Schema.Array(UsageReport));
export const SourcesWire = Schema.toCodecJson(SourcesOverview);
export const SecretSummaryWire = Schema.toCodecJson(SecretSummary);
export const SecretSummariesWire = Schema.toCodecJson(
  Schema.Array(SecretSummary),
);
/** A source's secret to set: its text, in the clear (see above). */
export const SetSourceSecretWire = Schema.Struct({
  source: Schema.String,
  secret: Schema.NonEmptyString,
  initial: Schema.optionalKey(Schema.Boolean),
  reservationVersion: Schema.optionalKey(Schema.Int),
  keepPreviousSeconds: KeepPreviousSeconds,
  setBy: Schema.String,
});
/** A destination's secret to roll, and who asked. */
export const RollDestinationSecretWire = Schema.Struct({
  destination: Schema.String,
  keepPreviousSeconds: KeepPreviousSeconds,
  setBy: Schema.String,
});
/** A destination's current secret: its text, in the clear (see above). */
export const RevealedSecretWire = Schema.toCodecJson(
  Schema.Struct({ secret: Schema.NonEmptyString, record: SecretRecord }),
);
export const CheckedAgainWire = Schema.toCodecJson(CheckedAgain);
export const TimelineWire = Schema.toCodecJson(RequestTimeline);
export const AttemptDetailWire = Schema.toCodecJson(AttemptDetail);
export const CheckAgainQueryWire = Schema.toCodecJson(CheckAgainQuery);
export const CheckedAgainBatchWire = Schema.toCodecJson(CheckedAgainBatch);
/**
 * A test event to sign and receive: what the client sent, from the source
 * it names, and the fault to make it with, if any.
 */
export const TestEventWire = Schema.toCodecJson(
  Schema.Struct({
    source: Schema.String,
    headers: Headers,
    body: Schema.Uint8Array,
    fault: Schema.NullOr(Fault),
  }),
);
/** Who an environment's alerts go to: never the webhook's address. */
export const AlertSettingsWire = Schema.toCodecJson(AlertSettings);
/** An alert webhook to set: its address, in the clear (see above). */
export const SetAlertWebhookWire = Schema.Struct({
  url: Schema.NonEmptyString,
  setBy: Schema.String,
});
/** The alert webhook's address, in the clear, for the alerter; or none. */
export const AlertWebhookWire = Schema.NullOr(
  Schema.Struct({ url: Schema.NonEmptyString }),
);
/** How a test alert leaves: its channels. */
export const AlertChannelsWire = Schema.Array(Channel);
/** What re-encrypting an environment's secrets did (`Secrets.reseal`). */
export const ResealedWire = Schema.Struct({
  resealed: Schema.Int,
  unreadable: Schema.Int,
});
/**
 * The secrets keys an object runs with: the version it seals with, and
 * each version it binds with the fingerprint of the key as it read it
 * (`SecretsKeyFingerprint`), `null` for one it could not read. Never a key.
 */
export const SecretsKeysWire = Schema.Struct({
  sealing: Schema.Int,
  keys: Schema.Array(
    Schema.Struct({
      version: Schema.Int,
      fingerprint: Schema.NullOr(Schema.String),
    }),
  ),
});
/** How many hours `usageHours` answers at most. */
export const UsageHoursLimit = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(1000),
);

/**
 * The environment was deleted: its object holds none of its data, accepts
 * nothing and answers nothing, and never will again. A caller answers as it
 * would for an environment that never existed.
 */
export class EnvironmentGone extends Schema.TaggedError<EnvironmentGone>()(
  "EnvironmentGone",
  {},
) {}

type Call<Wire extends Schema.Top, E = never> = Effect.Effect<
  Wire["Encoded"],
  E | EnvironmentGone | PersistenceError,
  RuntimeContext
>;

export const WorkspaceWire = Schema.NullOr(Saved);
/** Separate RPC names are intentional. During rollout an older object must
 * refuse a reviewed call rather than silently ignoring an extra argument. */
type Reviewed<F> = F extends (
  ...args: infer Args
) => Effect.Effect<infer A, infer E, infer R>
  ? (
      expectedVersion: number,
      ...args: Args
    ) => Effect.Effect<A, E | RoutingAhead, R>
  : never;

export interface EnvironmentRpc {
  readonly reviewedPublish: Reviewed<EnvironmentRpc["publish"]>;
  readonly reviewedTestEvent: Reviewed<EnvironmentRpc["testEvent"]>;
  readonly reviewedReplay: Reviewed<EnvironmentRpc["replayDelivery"]>;
  readonly reviewedSubscribe: Reviewed<EnvironmentRpc["subscribe"]>;
  readonly reviewedConnect: Reviewed<EnvironmentRpc["connectDestination"]>;

  readonly workspace: (
    input: typeof WorkspaceWire.Type,
    create: boolean,
  ) => Call<typeof WorkspaceWire>;
  /**
   * Stores one incoming webhook, with a delivery for every destination the
   * environment's routing connects its source to. If routing says how the
   * source is verified, it is checked first and stored with its verdict,
   * and one that failed under `enforce` is held: given no delivery. A
   * secret that cannot be read fails the call, and stores nothing. While
   * the terms refuse a sender's webhooks it fails with `AllowanceReached`,
   * and while they refuse held ones, one that would be held fails with
   * `HeldNotKept`; either stores and counts nothing (docs/billing.md).
   */
  readonly publish: (
    environmentId: EnvironmentId,
    input: Publication,
    origin?: typeof RouteOrigin.Type,
  ) => Call<
    typeof ReceivedWire,
    | EventConflict
    | PayloadTooLarge
    | EnvironmentPaused
    | AllowanceReached
    | HeldNotKept
  >;

  readonly receive: (
    input: IncomingRequest,
  ) => Call<
    typeof ReceivedWire,
    | PayloadTooLarge
    | EnvironmentPaused
    | AllowanceReached
    | HeldNotKept
    | SecretsKeyUnavailable
    | SecretUnreadable
  >;

  /**
   * Checks a held request again (docs/signatures.md, "Checking again"),
   * with what its source says now and its timestamp read against when it
   * arrived: delivered if it passes or nothing holds it any more, still
   * held if it fails. One not held is answered as it is, with nothing
   * done. A secret that cannot be read fails the call, changing nothing.
   * `by` is who asked, as a secret's setter is labelled, kept on the
   * check's event for the request's timeline; `null` when not known.
   */
  readonly verifyRequest: (
    environmentId: EnvironmentId,
    id: RequestId,
    by: string | null,
  ) => Call<
    typeof CheckedAgainWire,
    RequestNotFound | SecretsKeyUnavailable | SecretUnreadable
  >;

  /**
   * Checks again, as `verifyRequest` does, the held requests the query
   * names, a hundred a call, newest first; `next` says where to go on.
   */
  readonly verifyRequests: (
    environmentId: EnvironmentId,
    query: (typeof CheckAgainQueryWire)["Encoded"],
    by: string | null,
  ) => Call<
    typeof CheckedAgainBatchWire,
    SecretsKeyUnavailable | SecretUnreadable
  >;

  /**
   * Signs a test event as its source's scheme does, with the source's own
   * secret, made to fail as `fault` says, and receives it as `receive`
   * receives a webhook from ingest, marked as a test. Answers what was
   * received, never the headers it signed with.
   */
  readonly testEvent: (
    environmentId: EnvironmentId,
    input: (typeof TestEventWire)["Encoded"],
  ) => Call<
    typeof ReceivedWire,
    | PayloadTooLarge
    | EnvironmentPaused
    | SecretsKeyUnavailable
    | SecretUnreadable
    | TestEventRefused
  >;

  /** One page of requests, newest first. */
  readonly listRequests: (
    query: (typeof RequestsQueryWire)["Encoded"],
  ) => Call<typeof RequestPageWire>;

  /** Every delivery a request was given, each with its attempts. */
  readonly requestDeliveries: (
    id: RequestId,
  ) => Call<typeof DeliveryDetailsWire>;

  /** One request with its headers and body. */
  readonly getRequest: (
    id: RequestId,
  ) => Call<typeof RequestWire, RequestNotFound>;

  /** One page of deliveries, newest first. */
  readonly listDeliveries: (
    query: (typeof DeliveriesQueryWire)["Encoded"],
  ) => Call<typeof DeliveryPageWire>;

  /**
   * How many deliveries are in a state now, narrowed as a list is, counted
   * up to a cap.
   */
  readonly countDeliveries: (
    query: (typeof CountQueryWire)["Encoded"],
  ) => Call<typeof DeliveryCountWire>;

  /** What the environment received and delivered over a window. */
  readonly activity: (window: Window) => Call<typeof ActivityWire>;

  /** One delivery with its attempts. */
  readonly getDelivery: (
    id: DeliveryId,
  ) => Call<typeof DeliveryDetailWire, DeliveryNotFound>;

  /**
   * A request's timeline (docs/timeline.md): its stages, and a lane per
   * delivery, folded from what the environment keeps. Changes nothing,
   * and never reads the request's body.
   */
  readonly requestTimeline: (
    id: RequestId,
  ) => Call<typeof TimelineWire, RequestNotFound>;

  /**
   * One attempt of a delivery, whole: its response's headers as far as
   * they were kept, and what was sent beside the request's own headers,
   * a signature described and never its value. Changes nothing.
   */
  readonly attempt: (
    deliveryId: DeliveryId,
    attemptId: AttemptId,
  ) => Call<typeof AttemptDetailWire, AttemptNotFound>;

  /**
   * The request to send for a delivery that is still pending, signed, or
   * `null` when there is nothing to send. `SigningUnavailable` when it
   * could not be signed: it was not claimed, and stays pending.
   */
  readonly claimDelivery: (
    id: DeliveryId,
    /** Omitted by older dispatchers, which must leave work for the sweep. */
    supportsClaims?: true,
  ) => Effect.Effect<
    (typeof DispatchJobWire)["Encoded"] | null,
    EnvironmentGone | SigningUnavailable | PersistenceError,
    RuntimeContext
  >;

  /** Records what came of trying to send a delivery. */
  readonly recordAttempt: (
    input: (typeof RecordAttemptWire)["Encoded"],
  ) => Call<typeof DeliveryWire, DeliveryNotFound>;

  /**
   * Replays a delivery by hand: another attempt at the same delivery,
   * whatever its status. Answers it as it now is. `by` is who asked, as a
   * secret's setter is labelled, kept on the replay's event for the
   * request's timeline; `null` when not known. So for every replay.
   */
  readonly replayDelivery: (
    id: DeliveryId,
    by: string | null,
  ) => Call<typeof DeliveryWire, DeliveryNotFound>;

  /**
   * Cancels a pending delivery nobody holds, by hand: nothing more is sent
   * unless it is replayed. Answers it as it now is. One being sent is
   * `DeliverySending`, one settled `DeliverySettled`. `by` is who asked,
   * as for a replay.
   */
  readonly cancelDelivery: (
    id: DeliveryId,
    by: string | null,
  ) => Call<
    typeof DeliveryWire,
    DeliveryNotFound | DeliverySending | DeliverySettled
  >;

  /** One page of issues, the newest opened first, and how many are live. */
  readonly listIssues: (
    query: (typeof IssuesQueryWire)["Encoded"],
  ) => Call<typeof IssuePageWire>;

  /** One issue. */
  readonly getIssue: (id: IssueId) => Call<typeof IssueWire, IssueNotFound>;

  /**
   * Acknowledges an open issue: it stays grouped and counted, and is still
   * resolved on its own. One acknowledged or resolved already is answered
   * as it is. `by` is who asked, labelled as a secret's setter is.
   */
  readonly acknowledgeIssue: (
    id: IssueId,
    by: string,
  ) => Call<typeof IssueWire, IssueNotFound>;

  /**
   * Resolves a live issue by hand, for good: the next failure of its kind
   * opens a new one. One resolved already is answered as it is.
   */
  readonly resolveIssue: (
    id: IssueId,
    by: string,
  ) => Call<typeof IssueWire, IssueNotFound>;

  /** Replays one batch of the failed deliveries a query names. */
  readonly replayDeliveries: (
    query: (typeof ReplayQueryWire)["Encoded"],
    by: string | null,
  ) => Call<typeof ReplayedBatchWire>;

  /**
   * Replays a request to the destinations routing sends its source to now,
   * or to the one named among them: its delivery to each is replayed, and
   * one is created where it has none. Answers those deliveries as they now
   * are; none when routing sends the source nowhere (or not to the one
   * named).
   */
  readonly replayRequest: (
    id: RequestId,
    destination: string | null,
    by: string | null,
  ) => Call<typeof DeliveriesWire, RequestNotFound | RequestHeld>;

  /**
   * Replaces the environment's routing. Refused whole, naming the source,
   * if a source's `verify` is not one the registry accepts; and, unless
   * `force`, if it leaves out what was added one at a time since routing
   * was last applied whole (`RoutingAhead`).
   */
  readonly applyRouting: (
    environmentId: EnvironmentId,
    write: (typeof RoutingWriteWire)["Encoded"],
    force: boolean,
  ) => Call<typeof AppliedRoutingWire, InvalidVerify | RoutingAhead>;

  /**
   * Sends a source's webhooks to a destination, adding the destination
   * when it is new, without replacing routing whole: a new version over
   * the one in force. A connection already there changes nothing. A
   * destination there already is never changed (`DestinationExists`);
   * one not there needs a URL (`DestinationNotFound`).
   */
  readonly subscribe: (
    environmentId: EnvironmentId,
    input: Subscription,
    by: string,
  ) => Call<typeof AppliedRoutingWire, DestinationExists>;
  readonly connectDestination: (
    environmentId: EnvironmentId,
    input: (typeof ConnectWire)["Encoded"],
  ) => Call<
    typeof ConnectedRoutingWire,
    DestinationNotFound | DestinationExists | SourceExists
  >;

  /** The routing in force. */
  readonly getRouting: () => Call<typeof AppliedRoutingWire>;

  /**
   * Sets a source's secret, for any well-formed source name: a source
   * needs no declaring. With `keepPreviousSeconds` above 0 it is a roll.
   * A source routing verifies takes only a secret its scheme can make a
   * key of (`InvalidSecret`). Answers what the source now has, never the
   * secret.
   */
  readonly setSourceSecret: (
    environmentId: EnvironmentId,
    input: (typeof SetSourceSecretWire)["Encoded"],
  ) => Call<
    typeof SecretSummaryWire,
    TooManySecrets | SecretsKeyUnavailable | InvalidSecret
  >;

  /** Removes a source's secret, and the previous ones beside it. */
  readonly removeSourceSecret: (
    source: string,
  ) => Effect.Effect<
    void,
    SecretNotFound | EnvironmentGone | PersistenceError,
    RuntimeContext
  >;

  /**
   * A destination's signing secret, made the first time it is asked for.
   * Only for a destination the routing in force has.
   */
  readonly revealDestinationSecret: (
    environmentId: EnvironmentId,
    destination: string,
    setBy: string,
  ) => Call<
    typeof RevealedSecretWire,
    DestinationNotFound | SecretsKeyUnavailable | SecretUnreadable
  >;

  /**
   * Gives a destination routing has a new signing secret, the current one
   * kept for `keepPreviousSeconds`. Answers the new one.
   */
  readonly rollDestinationSecret: (
    environmentId: EnvironmentId,
    input: (typeof RollDestinationSecretWire)["Encoded"],
  ) => Call<
    typeof RevealedSecretWire,
    DestinationNotFound | TooManySecrets | SecretsKeyUnavailable
  >;

  /** What secrets are set, of sources and destinations: never a secret. */
  readonly listSecrets: () => Call<typeof SecretSummariesWire>;

  /**
   * Re-encrypts every secret the environment stores under a version of the
   * secrets key other than the one this Worker seals with
   * (docs/signatures.md, "The secrets key's life"), each written only over
   * the row as it was read. Answers how many were, and how many did not
   * decrypt and were left as they are. Harmless to repeat: a second run
   * answers none resealed. Works on a paused environment, and writes
   * nothing to the change log. Not on the public API: for whoever runs the
   * service, through the control plane.
   */
  readonly resealSecrets: (
    environmentId: EnvironmentId,
  ) => Call<typeof ResealedWire, SecretsKeyUnavailable | AlertsKeyUnavailable>;

  /** Who the environment's alerts go to. Never the webhook's address. */
  readonly alertSettings: () => Call<typeof AlertSettingsWire>;

  /** Mails the workspace's members its alerts, or stops. */
  readonly setMailAlerts: (on: boolean) => Call<typeof AlertSettingsWire>;

  /**
   * Sets the webhook alerts are posted to, in place of any: checked
   * (`InvalidWebhookUrl`), encrypted, and answered by its host and last
   * four. Whether the deployment posts to such an address is the API's
   * to check before, and the alerter's at send time.
   */
  readonly setAlertWebhook: (
    environmentId: EnvironmentId,
    input: (typeof SetAlertWebhookWire)["Encoded"],
  ) => Call<typeof AlertSettingsWire, InvalidWebhookUrl | AlertsKeyUnavailable>;

  /** Removes the alert webhook, if one is set. */
  readonly removeAlertWebhook: () => Call<typeof AlertSettingsWire>;

  /**
   * Hands a test alert off to everyone who is told, the way every alert
   * leaves; answers by which channels. `NothingToAlert` with nobody.
   */
  readonly testAlert: (
    environmentId: EnvironmentId,
  ) => Call<typeof AlertChannelsWire, NothingToAlert>;

  /**
   * The alert webhook's address, decrypted, for the alerter to post to:
   * the one call that answers it. Not on the public API.
   */
  readonly alertWebhook: (
    environmentId: EnvironmentId,
  ) => Call<typeof AlertWebhookWire, AlertsKeyUnavailable | WebhookUnreadable>;

  /**
   * The secrets keys this object's instance runs with: the sealing version
   * and each bound version's fingerprint. Never a key. Reads nothing of the
   * environment.
   */
  readonly secretsKeys: () => Call<typeof SecretsKeysWire>;

  /**
   * Each source routing names or a webhook came from in the last day:
   * where routing sends it, how it verifies, its secret's state and the
   * day's verdicts, read at one moment (`@durablehooks/api/Sources`).
   * Changes nothing, and decrypts nothing.
   */
  readonly sources: () => Call<typeof SourcesWire>;

  /**
   * Who is listening through the relay, from the runtime alone: nothing is
   * read from storage or written to it.
   *
   * The relay's upgrade itself is not a call: it arrives at the object's
   * `fetch`, which Alchemy's stub already has, so it is not declared here.
   */
  readonly presence: () => Effect.Effect<
    (typeof PresenceWire)["Encoded"],
    EnvironmentGone,
    RuntimeContext
  >;

  /**
   * Pauses the environment, for an operator's suspension: it accepts no
   * webhook and sends nothing until it is resumed, and reads still work.
   * Answers since when it is paused; pausing twice keeps the first time.
   */
  readonly pause: () => Call<typeof SinceWire>;

  /** Ends a pause, and sets the wake-up again so what is owed goes out. */
  readonly resume: () => Effect.Effect<
    void,
    EnvironmentGone | PersistenceError,
    RuntimeContext
  >;

  /** Since when the environment is paused, or `null`. */
  readonly pausedSince: () => Call<typeof PausedSinceWire>;

  /**
   * The ledger holds these hours at these versions (docs/usage.md,
   * "Settle"): each is marked settled up to that version, and a count
   * added since leaves it to be reported again. Called by the meter
   * Worker. Writes nothing to the change log.
   *
   * With `terms`, the environment keeps them in place of the last it was
   * told, and acts on them: refusing at `receive`, and retention
   * (docs/billing.md, "Where it is decided"). Without, nothing it keeps
   * of terms changes, so a meter from before terms changes nothing.
   */
  readonly applyTerms: (
    terms: (typeof TermsWire)["Encoded"],
  ) => Effect.Effect<void, EnvironmentGone | PersistenceError, RuntimeContext>;
  readonly settleUsage: (
    hours: (typeof SettledHoursWire)["Encoded"],
    terms?: (typeof TermsWire)["Encoded"],
  ) => Effect.Effect<void, EnvironmentGone | PersistenceError, RuntimeContext>;

  /**
   * The newest hours of the environment's own meter, newest first, at
   * most `limit` (1 to 1000), each with its version and the versions sent
   * and settled. Changes nothing.
   */
  readonly usageHours: (limit: number) => Call<typeof MeterHoursWire>;

  /**
   * Deletes everything the environment holds, for good: closes the relay's
   * socket, takes back the alarm, empties storage and leaves only the
   * marker that it is gone, with the environment's last usage. From then
   * on every call fails with `EnvironmentGone`.
   *
   * Answers that last usage: every hour the ledger had not confirmed, as
   * reports marked `final`, which it puts on the usage queue before
   * emptying storage and the marker keeps. None if nothing was unsettled,
   * or the object never learned which environment it is (it then counted
   * nothing). If the queue refuses them, it fails with storage untouched.
   * Purging a purged object succeeds, changes nothing, sends nothing and
   * answers the same reports, so a delete that stopped part-way is
   * finished by running it again.
   */
  readonly purge: () => Effect.Effect<
    (typeof UsageReportsWire)["Encoded"],
    PersistenceError,
    RuntimeContext
  >;
}
