/**
 * What runs inside each environment object once it has its bindings: it
 * checks for the marker of a deleted environment, opens the environment's
 * database, and answers the calls of `EnvironmentRpc`, and the runtime's
 * `fetch`, `alarm` and `webSocket*` handlers, by running the contexts' use
 * cases on it.
 *
 * It names nothing of Cloudflare. `EnvironmentLive.ts`, the Cloudflare side
 * of the object, gives it what it runs on: the object's storage, its alarm
 * and its sockets as ports of this app (`ObjectStorage`, `AlarmStore`,
 * `ObjectSockets`); the dispatch queue, the usage queue, the alerts queue
 * and the notices queue as the contexts' own ports (`DispatchQueue`,
 * `UsageReports`, `AlertQueue`, `Notices`); and the rest as values
 * (`Options`): the deployment's settings, read where Alchemy binds them,
 * the secrets keys, and how to open the database. So the same code runs in
 * workerd and, with stand-ins, in Bun.
 *
 * The one piece of logic here that is not wiring is where routing's answer
 * becomes the delivery context's input: in `receive`, `replayRequest` and
 * checking a held request again, where a webhook goes; and in `Destinations`, where a destination points
 * now, which the delivery context asks each time it hands a delivery out.
 * Neither context knows about the other, so the place that hosts both joins
 * them.
 *
 * The relay's socket (`RelaySockets.ts`) is both a port of the delivery
 * context, `Listeners`, through which it is nudged, and a caller of it, for
 * `Take` and `Outcome`. So it is built first, and its message handler is
 * given the use cases once they exist.
 *
 * **Watchers** (`WatcherSockets.ts`) are sent each row of the change log as
 * it is written. Nothing in the contexts tells them: the rows are read back
 * by sequence. So every call and handler here that can write to the log is
 * wrapped in `published`, which runs `publish` after it, whether it
 * succeeded or failed (a failure can come after a write), and never lets
 * publishing fail or delay it beyond reading which watchers there are. A
 * new call that writes must be wrapped too, or watchers see its rows only
 * when something else writes.
 *
 * **Paused.** An operator's suspension is the delivery context's pause
 * (`Pauses`), kept in the environment's own database, so the rule that a
 * paused environment takes nothing and sends nothing is decided and tested
 * in one place, in that context. This file only passes the calls on, and
 * has no rule of its own about it.
 *
 * **Gone.** A deleted environment's object is emptied by `purge`, which
 * leaves one key in storage, `goneKey`. Migrations run when an instance is
 * constructed (`Drizzle.DurableObject` applies whatever its history table
 * lacks), and emptying storage drops that table too, so an emptied object
 * constructed again would quietly recreate every table and take webhooks
 * again. So the marker is read first, before the database is opened
 * (`Options.openDatabase` is run only after): an
 * instance that finds it opens no database, runs no migration, and answers
 * every call with `EnvironmentGone`. The instance that purged switches to
 * the same answers at once, and keeps them until it is evicted; the next
 * instance is constructed from the marker alone. It is not restarted with
 * `state.abort`: a reset breaks the stubs other Workers hold for it, and
 * their next calls fail as unreachable instead of being refused.
 *
 * **Usage** (docs/usage.md) is counted by the repositories, in the
 * transaction that stores what is counted. Here, each call that can count
 * (`receive`, `recordAttempt`, a machine's frames, a sweep that gave up on
 * a delivery, a check again that releases, `replayRequest`, which may
 * create a delivery) tells `Metering` after it, which asks to be woken
 * within the flush interval, and never fails the call. The alarm reports
 * (`Metering.report`), and the meter Worker confirms with `settleUsage`.
 * A report names its environment, which an alarm does not carry, so the
 * object keeps its identifier in storage the first time a call carries it
 * (`receive`, `applyRouting`), and an environment from before that is
 * found from its stored requests (`RecordedEnvironmentId`). One that knows
 * neither has stored nothing, so it has counted nothing to report.
 *
 * **Milestones.** The environment's first webhook taken and its first
 * delivery delivered are told to whoever runs the service, once each for
 * good, as notices on the notices queue (docs/notices.md): `receive`, a
 * check again that releases held webhooks, and every attempt recorded
 * (the dispatcher's `recordAttempt` and a machine's `Outcome`, through the
 * `Deliveries` the relay is given), are followed by `Milestones.ts`, which
 * decides from the environment's own rows (`Firsts.ts`) and a key in
 * storage, and never fails or holds up the call. A test event, and a
 * webhook held by verification, is stored but is not the first webhook. A
 * paused environment stores nothing, so it reaches no milestone; a replay
 * stores no request, and a delivery it delivers is the first only if none
 * was before.
 *
 * **Issues** are the delivery context's alone: every attempt recorded
 * opens, counts in or resolves its destination's issues in its own
 * transaction (`settle`), so `recordAttempt`, a machine's `Outcome` and
 * the sweep need nothing here; `acknowledgeIssue` and `resolveIssue` are
 * published, as every call that writes to the log is.
 *
 * **Alerts** (`@durablehooks/alerts`) hang off issues: the delivery
 * context's `IssueListener` is filled here with the alerts context's
 * `Alerts.heard`, told each issue that opened or was resolved in that
 * context's own terms (`changeOf`: identifiers, the destination, the kind,
 * the counts; an acknowledgement is not told). It decides by the rate rule
 * what to tell, records it, and hands each alert off on the alerts queue
 * (`AlertQueueResource.ts`), never failing or holding up the attempt that
 * caused it. An alert held by the rate rule is told on the alarm, as a
 * third asker of its own (`Alarm.ts`). A held issue is read as it stands
 * then through the delivery context's repository (`LiveIssues`), the one
 * other place the two meet. The alert webhook is encrypted on the same
 * keys as secrets (`AlertsCipher`), decrypted only for the alerter
 * (`alertWebhook`), and re-encrypted by `resealSecrets` with them.
 *
 * **The alarm** has four askers, the sweep, usage, alerts and retention,
 * and `Alarm.ts` keeps it for all of them: the only code that touches it.
 * A purge takes it back, hands the environment's last usage to the usage
 * queue, and keeps it in the marker (`purgeStorage`).
 *
 * **Retention** (docs/definition.md, "Retention") is the delivery
 * context's `Pruning`: on retention's own wake-up it deletes the oldest
 * requests that have aged out, whole, a batch at a time. How long an
 * environment keeps its history is the `RetentionPolicy` port, filled
 * here from the terms the environment was last told and, where they say
 * no number of days, `DURABLEHOOKS_RETENTION_DAYS`, a whole number of
 * days (`RetentionPolicy.told`); with neither, nothing is pruned for age.
 * Past the storage ceiling it prunes the oldest settled requests whatever
 * either says, and every webhook asks it to check the database's size
 * (`checkSize`). A paused environment is pruned all the same, and a run
 * never fails the alarm.
 *
 * **Terms** (docs/billing.md) come with the meter's settle (`Terms.ts`),
 * and are handed to the delivery context in its own words (`limitsOf`):
 * `Limiting.tell` keeps them, `Requests` refuses by them at `receive` (a
 * test event never, so its call dies on a refusal rather than say one),
 * and retention reads their days.
 *
 * **Verifying** (docs/signatures.md) is the other place routing and a
 * context meet: what routing says of a source's `verify`, kept there as
 * written, is read here with the signatures context's registry
 * (`Verification.schemeOf`). When routing is applied, every source's is
 * checked first, and one the registry refuses refuses the whole apply
 * (`InvalidVerify`). When a webhook arrives from a source that verifies,
 * it is checked against the source's secrets in force (`Verification`),
 * with its timestamp read against the moment of receipt, and the check
 * becomes the delivery context's verdict (`verdictOf`): `Requests.receive`
 * is given it with the targets, and none if it failed under `enforce`. A
 * secret that cannot be read is no verdict: the call fails, and ingest
 * answers 503. A `verify` stored in routing that no longer reads was
 * checked when it was applied, so it is a defect, never "not checked".
 * A paused environment is refused before any of that (`Requests.accepting`,
 * the delivery context's rule), so nothing is decrypted for a webhook that
 * will not be taken.
 *
 * **Checking again** (`verifyRequest`, `verifyRequests`) is the same join
 * run later: a held request is judged (`judge`) with what routing says of
 * its source now and the secrets in force now, its timestamp read against
 * when it arrived, and the delivery context's `Rechecks` decides what that
 * does to it. A **test event** (`testEvent`) is signed with the source's
 * own secrets (`TestEvents`) and then received through `receiveIncoming`,
 * the one path a webhook from ingest takes, marked as a test.
 *
 * **Signing** joins them the other way: the delivery context asks for a
 * delivery's signing headers as it hands it out (`DeliverySigning`), and
 * this answers from the signatures context's `Signing`, with what routing
 * says of the request's source now and the verdict the request was stored
 * with. A destination's first signing secret is made then, and logged, so
 * `claimDelivery` and the relay's `Take` are both published. A delivery
 * that cannot be signed is not handed out (`SigningUnavailable`).
 *
 * **Sources** (`sources`) is the third join: routing names the sources and
 * says how each verifies, the signatures context keeps their secrets, and
 * the delivery context counts their verdicts (`ActivityOverview.verdicts`).
 * One call reads all three, and the API's `Sources.overviewOf` describes
 * them.
 *
 * **Secrets** (`@durablehooks/signatures`, docs/signatures.md) are kept
 * encrypted in the environment's database, under a key derived from a
 * secrets key the host Worker binds: every version the keyring binds
 * (`SecretsKeySecret`), each read the first time a secret under it is
 * encrypted or decrypted and then kept for the instance's life. New ones
 * are sealed with the keyring's sealing version; `resealSecrets` moves the
 * rest to it, and `secretsKeys` says, by fingerprint, which keys this
 * instance read. The key derived is the environment's own, so the
 * calls that encrypt or decrypt carry the environment's identifier, and
 * one this object was not told before is kept as `receive`'s is
 * (`ownId`). A destination's secret is revealed or rolled only for a
 * destination routing has now; a source's may be set for any source name,
 * and for one routing verifies only if its scheme can make a key of it.
 *
 * The settings are read by `EnvironmentLive.ts` in its outer Effect, and
 * given here as values (`Options`). The retry schedule is the default
 * unless the deployment sets `DURABLEHOOKS_RETRY_SECONDS`: seconds, one
 * wait per retry, separated by commas (`30,120,600`). Empty means no
 * retries. Likewise the flush schedule, with
 * `DURABLEHOOKS_USAGE_FLUSH_SECONDS`: the flush interval in seconds, with
 * the waits to send again in proportion (`FlushSchedule`).
 * A local stack under test gives both waits of milliseconds; a deployed
 * one may give nothing under a second (`Schedules.ts`). And the retention,
 * with `DURABLEHOOKS_RETENTION_DAYS`: a value that is not a whole number of
 * days, at least 1, stops the stack being built.
 */
import { Semaphore } from "effect";
import { WorkspaceWire } from "./EnvironmentRpc.ts";
import type { EndpointGeneration } from "@durablehooks/kernel/EndpointGeneration";
import { SecretSummary } from "@durablehooks/signatures/domain/SecretSummary";
import { SecretRecord } from "@durablehooks/signatures/domain/SecretRecord";
import * as Actions from "@durablehooks/routing/domain/Actions";
import { Subscription } from "@durablehooks/routing/domain/RoutingDefinition";
import {
  bodyOf,
  EventConflict,
  Publication,
} from "@durablehooks/routing/domain/Publication";
import * as Sources from "@durablehooks/api/Sources";
import { refusedVerify } from "@durablehooks/api/SourcesVerify";
import { ActivityOverview } from "@durablehooks/delivery/application/ActivityOverview";
import { Timelines } from "@durablehooks/delivery/application/Timelines";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import { Deliveries } from "@durablehooks/delivery/application/Deliveries";
import { DeliveryReads } from "@durablehooks/delivery/application/DeliveryReads";
import { DeliverySigning } from "@durablehooks/delivery/application/DeliverySigning";
import { Destinations } from "@durablehooks/delivery/application/Destinations";
import { DispatchQueue } from "@durablehooks/delivery/application/DispatchQueue";
import { IssueListener } from "@durablehooks/delivery/application/IssueListener";
import { IssueRepository } from "@durablehooks/delivery/application/IssueRepository";
import type { Issue } from "@durablehooks/delivery/domain/Issue";
import type { IssueEvent } from "@durablehooks/delivery/domain/IssueEvent";
import { AlertQueue } from "@durablehooks/alerts/application/AlertQueue";
import { Alerts } from "@durablehooks/alerts/application/Alerts";
import { AlertsWakeup } from "@durablehooks/alerts/application/AlertsWakeup";
import { Cipher as AlertsCipherPort } from "@durablehooks/alerts/application/Cipher";
import { LiveIssues } from "@durablehooks/alerts/application/LiveIssues";
import type {
  AlertIssue,
  IssueChange,
} from "@durablehooks/alerts/domain/Alert";
import * as AlertSettingsRepositorySqlite from "@durablehooks/sqlite/AlertSettingsRepositorySqlite";
import * as AlertStateSqlite from "@durablehooks/sqlite/AlertStateSqlite";
import * as AlertsCipher from "@durablehooks/secrets-store/AlertsCipher";
import { Issues } from "@durablehooks/delivery/application/Issues";
import { Listeners } from "@durablehooks/delivery/application/Listeners";
import { Pauses } from "@durablehooks/delivery/application/Pauses";
import { Rechecks } from "@durablehooks/delivery/application/Rechecks";
import { Replays } from "@durablehooks/delivery/application/Replays";
import { Cancels } from "@durablehooks/delivery/application/Cancels";
import {
  IncomingRequest,
  Requests,
} from "@durablehooks/delivery/application/Requests";
import type { ReceivedRequest } from "@durablehooks/delivery/domain/ReceivedRequest";
import { Verification as Verdict } from "@durablehooks/delivery/domain/Verification";
import { SigningUnavailable } from "@durablehooks/delivery/application/SigningUnavailable";
import { Sweep } from "@durablehooks/delivery/application/Sweep";
import { Pruning } from "@durablehooks/delivery/application/Pruning";
import { RetentionPolicy } from "@durablehooks/delivery/application/RetentionPolicy";
import { DatabaseSize } from "@durablehooks/delivery/application/DatabaseSize";
import { Limiting } from "@durablehooks/delivery/application/Limiting";
import { RetentionWakeup } from "@durablehooks/delivery/application/RetentionWakeup";
import { RetryPolicy } from "@durablehooks/delivery/application/RetryPolicy";
import { Wakeup } from "@durablehooks/delivery/application/Wakeup";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { IssueId } from "@durablehooks/delivery/domain/IssueId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import * as Retention from "@durablehooks/delivery/domain/Retention";
import { Window } from "@durablehooks/delivery/domain/Stats";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Notices } from "@durablehooks/notices/application/Notices";
import {
  Routing,
  checkVersion,
} from "@durablehooks/routing/application/Routing";
import type { RoutingAhead } from "@durablehooks/routing/application/RoutingAhead";
import {
  DestinationName,
  SourceName,
  sourceOf,
} from "@durablehooks/routing/domain/Names";
import type {
  RoutingDefinition,
  Target,
} from "@durablehooks/routing/domain/RoutingDefinition";
import * as ChangeLog from "@durablehooks/sqlite/ChangeLog";
import { Database } from "@durablehooks/sqlite/Database";
import * as DeliveryHistorySqlite from "@durablehooks/sqlite/DeliveryHistorySqlite";
import * as DeliveryRepositorySqlite from "@durablehooks/sqlite/DeliveryRepositorySqlite";
import * as Firsts from "@durablehooks/sqlite/Firsts";
import * as IssueRepositorySqlite from "@durablehooks/sqlite/IssueRepositorySqlite";
import * as PauseRepositorySqlite from "@durablehooks/sqlite/PauseRepositorySqlite";
import * as RequestRepositorySqlite from "@durablehooks/sqlite/RequestRepositorySqlite";
import * as RoutingRepositorySqlite from "@durablehooks/sqlite/RoutingRepositorySqlite";
import * as MeterRepositorySqlite from "@durablehooks/sqlite/MeterRepositorySqlite";
import * as LimitsRepositorySqlite from "@durablehooks/sqlite/LimitsRepositorySqlite";
import * as RecordedEnvironmentId from "@durablehooks/sqlite/RecordedEnvironmentId";
import * as SecretRepositorySqlite from "@durablehooks/sqlite/SecretRepositorySqlite";
import * as StatsRepositorySqlite from "@durablehooks/sqlite/StatsRepositorySqlite";
import * as AeadCipher from "@durablehooks/secrets-store/AeadCipher";
import * as SecretsKeys from "@durablehooks/secrets-store/SecretsKeys";
import { DestinationNotFound } from "@durablehooks/routing/application/DestinationNotFound";
import { Cipher } from "@durablehooks/signatures/application/Cipher";
import type { InvalidVerify } from "@durablehooks/signatures/application/InvalidVerify";
import { Secrets } from "@durablehooks/signatures/application/Secrets";
import { Signing } from "@durablehooks/signatures/application/Signing";
import { TestEvents } from "@durablehooks/signatures/application/TestEvents";
import {
  schemeOf,
  Verification,
} from "@durablehooks/signatures/application/Verification";
import { Check } from "@durablehooks/signatures/domain/Check";
import type { Scheme } from "@durablehooks/signatures/domain/Scheme";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { FlushPolicy } from "@durablehooks/usage/application/FlushPolicy";
import { Metering } from "@durablehooks/usage/application/Metering";
import { StorageSize } from "@durablehooks/usage/application/StorageSize";
import {
  UsageReports,
  UsageReportsError,
} from "@durablehooks/usage/application/UsageReports";
import { UsageWakeup } from "@durablehooks/usage/application/UsageWakeup";
import * as FlushSchedule from "@durablehooks/usage/domain/FlushSchedule";
import type { UsageReport } from "@durablehooks/usage/domain/UsageReport";
import {
  Context,
  DateTime,
  type Duration,
  Effect,
  Layer,
  Option,
  Redacted,
  Result,
  Schema,
  type Scope,
} from "effect";
import { Aead, Kdf, Mac, SecureRandom } from "effect/crypto";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Alarm from "./Alarm.ts";
import { AlarmStore } from "./AlarmStore.ts";
import * as Milestones from "./Milestones.ts";
import { ObjectSockets, type Socket } from "./ObjectSockets.ts";
import { ObjectStorage } from "./ObjectStorage.ts";
import { limitsOf, TermsWire } from "./Terms.ts";
import * as RelaySockets from "./RelaySockets.ts";
import * as WatcherSockets from "./WatcherSockets.ts";
import {
  AlertChannelsWire,
  AlertSettingsWire,
  AlertWebhookWire,
  SetAlertWebhookWire,
  ActivityWire,
  AppliedRoutingWire,
  ConnectedRoutingWire,
  AttemptDetailWire,
  CheckAgainQueryWire,
  CheckedAgainBatchWire,
  CheckedAgainWire,
  TestEventWire,
  CountQueryWire,
  DeliveriesQueryWire,
  DeliveryCountWire,
  DeliveryDetailsWire,
  DeliveryDetailWire,
  DeliveryPageWire,
  DeliveryWire,
  DispatchJobWire,
  EnvironmentGone,
  type EnvironmentRpc,
  RouteOrigin,
  IssuePageWire,
  IssuesQueryWire,
  IssueWire,
  PausedSinceWire,
  PresenceWire,
  ReceivedWire,
  RecordAttemptWire,
  DeliveriesWire,
  ReplayedBatchWire,
  MeterHoursWire,
  ReplayQueryWire,
  RequestPageWire,
  RequestsQueryWire,
  RequestWire,
  RevealedSecretWire,
  RollDestinationSecretWire,
  RoutingWriteWire,
  ConnectWire,
  SecretSummariesWire,
  ResealedWire,
  SecretsKeysWire,
  SecretSummaryWire,
  SetSourceSecretWire,
  SettledHoursWire,
  SinceWire,
  SourcesWire,
  TimelineWire,
  UsageHoursLimit,
  UsageReportsWire,
} from "./EnvironmentRpc.ts";

// Arguments arrive from another Worker as plain data, so they are checked
// again here. A caller that sends something else has a bug: it is a defect.
const decode = <S extends Schema.Top>(schema: S) => {
  const decodeUnknown = Schema.decodeUnknownEffect(schema);
  return (input: unknown) => Effect.orDie(decodeUnknown(input));
};

// A result that cannot be encoded with its own Schema is a defect too.
const encode = <S extends Schema.Top>(schema: S) => {
  const encodeValue = Schema.encodeEffect(schema);
  return (value: S["Type"]) => Effect.orDie(encodeValue(value));
};

/**
 * An input that carries a secret, decoded as `decode` does, except that
 * one that does not decode dies without saying what it was: a Schema's
 * message quotes the value it refused, which would be the secret.
 */
const decodeSecretInput = <S extends Schema.Top>(schema: S) => {
  const decodeUnknown = Schema.decodeUnknownEffect(schema);
  return (input: unknown) =>
    decodeUnknown(input).pipe(
      Effect.mapError(
        () => new Error("an input carrying a secret did not decode"),
      ),
      Effect.orDie,
    );
};

const decodeIncoming = decode(IncomingRequest);
const decodeRequestsQuery = decode(RequestsQueryWire);
const decodeDeliveriesQuery = decode(DeliveriesQueryWire);
const decodeCountQuery = decode(CountQueryWire);
const decodeWindow = decode(Window);
const decodeRequestId = decode(RequestId);
const decodeDeliveryId = decode(DeliveryId);
const decodeAttemptId = decode(AttemptId);
const decodeIssueId = decode(IssueId);
const decodeIssuesQuery = decode(IssuesQueryWire);
/**
 * Who asked for a replay or a check made again, as the API labels its
 * caller (`SetBy.ts`): `null`, or absent from a caller from before it was
 * passed, is not known.
 */
const decodeAsked = decode(Schema.NullishOr(Schema.String));
const decodeBy = (input: unknown) =>
  Effect.map(decodeAsked(input), (by) => by ?? undefined);
const decodeEnvironmentId = decode(EnvironmentId);
const decodeAttempt = decode(RecordAttemptWire);
const decodeWrite = decode(RoutingWriteWire);
const decodeConnect = decode(ConnectWire);
/** Absent from a caller from before it was passed: not forced. */
const decodeForce = decode(Schema.UndefinedOr(Schema.Boolean));
const decodeReplayQuery = decode(ReplayQueryWire);
const decodeDestinationName = decode(Schema.NullOr(Schema.String));
const decodeSettledHours = decode(SettledHoursWire);
/** Absent from a meter from before terms: nothing kept of them changes. */
const decodeTerms = decode(Schema.UndefinedOr(TermsWire));
const decodeUsageHoursLimit = decode(UsageHoursLimit);
const decodeSetSourceSecret = decodeSecretInput(SetSourceSecretWire);
const decodeRollDestination = decode(RollDestinationSecretWire);
const decodeSourceName = decode(SourceName);
const decodeText = decode(Schema.String);
const decodeCheckAgainQuery = decode(CheckAgainQueryWire);
const decodeTestEvent = decode(TestEventWire);
const decodeSetAlertWebhook = decodeSecretInput(SetAlertWebhookWire);
const decodeOn = decode(Schema.Boolean);
// What a marker holds was written by this code: one that does not decode
// is a defect, as any other value of ours that does not.
const decodeUsageReports = decode(UsageReportsWire);

const encodeReceived = encode(ReceivedWire);
const encodeRequest = encode(RequestWire);
const encodeRequestPage = encode(RequestPageWire);
const encodeDelivery = encode(DeliveryWire);
const encodeDeliveryPage = encode(DeliveryPageWire);
const encodeIssue = encode(IssueWire);
const encodeIssuePage = encode(IssuePageWire);
const encodeDeliveryCount = encode(DeliveryCountWire);
const encodeDeliveryDetail = encode(DeliveryDetailWire);
const encodeDeliveryDetails = encode(DeliveryDetailsWire);
const encodeActivity = encode(ActivityWire);
const encodeJob = encode(DispatchJobWire);
const encodeConnected = encode(ConnectedRoutingWire);
const encodeRouting = encode(AppliedRoutingWire);
const encodePresence = encode(PresenceWire);
const encodeReplayed = encode(ReplayedBatchWire);
const encodeDeliveries = encode(DeliveriesWire);
const encodeSince = encode(SinceWire);
const encodePausedSince = encode(PausedSinceWire);
const encodeMeterHours = encode(MeterHoursWire);
const encodeUsageReports = encode(UsageReportsWire);
const encodeSecretSummary = encode(SecretSummaryWire);
const encodeSecretSummaries = encode(SecretSummariesWire);
const encodeResealed = encode(ResealedWire);
const encodeSecretsKeys = encode(SecretsKeysWire);
const encodeRevealed = encode(RevealedSecretWire);
const encodeSources = encode(SourcesWire);
const encodeCheck = encode(Schema.toCodecJson(Check));
const encodeCheckedAgain = encode(CheckedAgainWire);
const encodeCheckedAgainBatch = encode(CheckedAgainBatchWire);
const encodeTimeline = encode(TimelineWire);
const encodeAttemptDetail = encode(AttemptDetailWire);
const encodeAlertSettings = encode(AlertSettingsWire);
const encodeAlertWebhook = encode(AlertWebhookWire);
const encodeAlertChannels = encode(AlertChannelsWire);

/** An issue as the alerts context is told it. */
const alertIssueOf = (issue: Issue): AlertIssue => ({
  issueId: issue.id,
  destination: issue.destination,
  kind: issue.kind,
  attemptsFailed: issue.attemptsFailed,
  deliveriesAffected: issue.deliveriesAffected,
  startedAt: issue.firstSeenAt,
});

/**
 * What the alerts context is told of an issue event: an opening or a
 * resolving, as it stood then; an acknowledgement is nothing to tell.
 */
const changeOf = (event: IssueEvent): IssueChange | null => {
  const issue: AlertIssue = {
    issueId: event.issueId,
    destination: event.destination,
    kind: event.kind,
    attemptsFailed: event.attemptsFailed,
    deliveriesAffected: event.deliveriesAffected,
    startedAt: event.occurredAt,
  };
  switch (event._tag) {
    case "IssueOpened":
      return { _tag: "IssueOpened", issue };
    case "IssueAcknowledged":
      return null;
    case "IssueResolved":
      return {
        _tag: "IssueResolved",
        // An event's time is its own: when the issue started is what
        // alerts kept of its opening.
        issue,
        resolvedAt: event.occurredAt,
        byHand: event.by !== null,
      };
  }
};

const decodeRelayPath = Schema.decodeUnknownOption(
  Schema.TemplateLiteralParser(["/v1/environments/", EnvironmentId, "/relay"]),
);
const decodeStoredEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);
const decodeStoredIssueId = Schema.decodeUnknownOption(IssueId);

/**
 * The one key a deleted environment's storage keeps. Its presence is what
 * makes an instance refuse everything instead of opening a database.
 */
const goneKey = "durablehooks.gone";

/**
 * Kept beside `goneKey`, written in the same `put`: the environment's last
 * usage, as final reports in their JSON form, which every purge answers.
 */
const finalReportsKey = "durablehooks.final_reports";

/** Which environment this object is, once a call has said so. */
const environmentIdKey = "durablehooks.environment_id";

const gone = Effect.fail(new EnvironmentGone({}));

/** Closes a socket; one already closed is passed over. */
const closeSocket = (socket: Socket, reason: string) =>
  socket.close(1001, reason);

/** The handlers only the runtime calls, beside the calls of `EnvironmentRpc`. */
type RuntimeHandler =
  "fetch" | "webSocketMessage" | "webSocketClose" | "webSocketError" | "alarm";

const isDestinationName = Schema.is(DestinationName);
const isSourceName = Schema.is(SourceName);

/** A # cannot occur in a public destination name. Older subscribers
 * and forwarding routes retain their existing key and encryption context. */
const signingName = (name: string, generation?: EndpointGeneration) =>
  generation === undefined ? name : name + "#" + generation;

/** A routing target, as the delivery context is given it. */
const deliveryTarget = (target: Target) => ({
  destination: target.destination,
  url: target.url,
  timeoutSeconds: target.timeoutSeconds,
  via: target.via,
  ...(target.retries === undefined ? {} : { retries: target.retries }),
});

/**
 * Every source in a definition about to be applied, checked as the API
 * checks it (`refusedVerify`): the first that says what a source does not
 * take, or whose `verify` the registry refuses, naming the source.
 */
const checkSources = (
  definition: RoutingDefinition,
): Effect.Effect<void, InvalidVerify> =>
  Option.match(refusedVerify(definition), {
    onSome: Effect.fail,
    onNone: () => Effect.void,
  });

/**
 * How a source is verified under the routing in force, or `undefined` when
 * routing says nothing of it. A `verify` that does not read was refused
 * when routing was applied (`checkSources`), so one stored that no longer
 * does is a defect: never read as "not verified", which would deliver
 * what should have been checked.
 */
const schemeInForce = (
  definition: RoutingDefinition,
  source: SourceName,
): Effect.Effect<Scheme | undefined> =>
  Result.match(schemeOf(source, definition.verifyOf(source)), {
    onSuccess: Effect.succeed,
    onFailure: Effect.die,
  });

/**
 * Whether a secret may be set for a source: any may for a source routing
 * does not verify, and for one it does, only a secret its scheme can make
 * a key of (`Scheme.key`, `InvalidSecret`), so a wrong secret is refused
 * when it is set rather than when the first webhook arrives. The refusal's
 * message never holds the secret.
 */
const checkSourceSecret = (
  definition: RoutingDefinition,
  source: SourceName,
  secret: SigningSecret.SigningSecret,
) =>
  Effect.flatMap(schemeInForce(definition, source), (scheme) =>
    scheme === undefined
      ? Effect.void
      : Result.match(scheme.key(secret, "current"), {
          onSuccess: () => Effect.void,
          onFailure: Effect.fail,
        }),
  );

/**
 * A check as the delivery context keeps it: its status and the source's
 * mode, which it acts on, and the rest as its caller's JSON, the check in
 * the JSON form of its own Schema.
 */
const verdictOf = (scheme: Scheme, check: Check) =>
  Effect.map(
    encodeCheck(check),
    (json) =>
      new Verdict({
        status: check.verified ? "verified" : "failed",
        mode: scheme.mode,
        reason:
          check.verdict._tag === "Failed" ? check.verdict.reason._tag : null,
        scheme: scheme.name,
        check: json,
      }),
  );

/**
 * The crypto the object signs, checks and encrypts with: WebCrypto, as a
 * Worker has it.
 */
const WebCrypto: Layer.Layer<
  Aead.Aead | Kdf.Kdf | Mac.Mac | SecureRandom.SecureRandom
> = Layer.mergeAll(
  Aead.layerWebCrypto,
  Kdf.layerWebCrypto,
  Mac.layerWebCrypto,
).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto));

/** Where a webhook from the source a path names goes, in this routing. */
const targetsOf = (
  definition: RoutingDefinition,
  version: number,
  source: string | null,
) =>
  source !== null && isSourceName(source)
    ? definition.targetsFor(source).map((t) => {
        const route = Actions.publication(t.url);
        if (!route) return deliveryTarget(t);
        return {
          ...deliveryTarget(t),
          queuedVersion: version,
          queuedSubscribers: definition
            .subscribers(route.recipient, "github.notice")
            .map((s) => s.destination),
        };
      })
    : [];

/** What the object is given beside its ports, by the Cloudflare side. */
export interface Options {
  /** The runtime's identifier of this object, said when it starts. */
  readonly objectId: string;
  /** A bot-trusted source key may verify input but never sign deliveries. */
  readonly botSource?: {
    readonly environment: EnvironmentId;
    readonly source: SourceName;
  };
  /** Directory check for webhook admission and relay access. Open stacks have no directory. */
  readonly directoryAccess:
    | ((id: EnvironmentId) => Effect.Effect<boolean, PersistenceError>)
    | undefined;
  /** The deployment's retry waits (`Schedules.retryWaits`), if it sets them. */
  readonly retryWaits: Option.Option<ReadonlyArray<Duration.Duration>>;
  /** The deployment's flush interval (`Schedules.flushInterval`), if set. */
  readonly flushInterval: Option.Option<Duration.Duration>;
  /** How many days history is kept (`DURABLEHOOKS_RETENTION_DAYS`), if set. */
  readonly retentionDays: Option.Option<number>;
  /**
   * The secrets keys, a version each: bound to the host Worker alone, each
   * read when first needed and kept for the instance's life.
   */
  readonly secretsKeys: SecretsKeys.SecretsKeys;
  /**
   * Opens the environment's database, applying pending migrations first.
   * Run once, when an instance starts, and only once the gone marker has
   * been looked for: never for a deleted environment.
   */
  readonly openDatabase: Effect.Effect<Database["Service"], never, Scope.Scope>;
  /**
   * The crypto it signs, checks and encrypts with: WebCrypto when left
   * out, as a Worker has it. A test that moves a `TestClock` gives
   * `CryptoAtOnce`, which answers the same bytes without waiting.
   */
  readonly crypto?: Layer.Layer<
    Aead.Aead | Kdf.Kdf | Mac.Mac | SecureRandom.SecureRandom
  >;
}

/**
 * Builds an instance: what its constructor runs, before it answers any
 * call. Answers its handlers: every call of `EnvironmentRpc` and the
 * runtime's own, on `Socket`s, which the Cloudflare side hands over.
 */
export const make = (options: Options) =>
  Effect.gen(function* () {
    const { secretsKeys } = options;
    const SecretsCrypto = options.crypto ?? WebCrypto;
    const storage = yield* ObjectStorage;
    const sockets = yield* ObjectSockets;
    const dispatchQueue = yield* DispatchQueue;
    // Where usage is reported, and a purged environment's last usage.
    const usageReports = yield* UsageReports;
    // Where a tenant's alerts are handed off: never fails its caller.
    const alertQueue = yield* AlertQueue;
    // Where the environment's milestones are told: never fails its caller.
    const notices = yield* Notices;
    // A retry setting that is not a list of waits is a broken deployment,
    // refused where it is read.
    const RetryPolicyLive = Option.match(options.retryWaits, {
      onNone: () => RetryPolicy.layer,
      onSome: RetryPolicy.layerWith,
    });
    // So is a flush interval that is not a wait.
    const flushSchedule = Option.match(options.flushInterval, {
      onNone: () => FlushSchedule.defaults,
      onSome: FlushSchedule.fromInterval,
    });
    // And a retention that is not a whole number of days, at least one.
    // What the terms the environment is told say wins over it.
    const deploymentKeep = Option.map(options.retentionDays, Retention.ofDays);
    const RetentionPolicyLive = RetentionPolicy.told(
      Effect.succeed(deploymentKeep),
    );

    // An object has one alarm, and `Alarm.ts` is the only code that
    // touches it, for all of its askers: the sweep's wake-up here, and
    // usage's, alerts' and retention's below. Pausing takes back only
    // the sweep's.
    const alarm = Alarm.make(storage, yield* AlarmStore);
    const wakeup = Wakeup.of(alarm.sweep);

    /**
     * Empties the object for good: closes every socket, takes back the
     * alarm, reads the environment's last usage (`final`) and hands it
     * to the usage queue (`handOff`), deletes all of storage, then writes
     * the marker with that usage in one `put`, so the two land together.
     * Answers that usage.
     *
     * The usage leaves the object before anything is deleted, so an
     * object that stops between emptying storage and writing the marker
     * has already handed it on: the meter records it like any report
     * (docs/usage.md, "Deleting an environment"). If it cannot be handed
     * on, the purge fails with storage untouched, after `intact`, which
     * puts the instance back as it was.
     *
     * Each step is harmless to repeat. A purge that finds the marker
     * answers the usage it keeps, never reading again from storage that
     * is gone, and sends nothing; one that stopped before the marker was
     * written is finished by purging again.
     */
    const purgeStorage = (steps: {
      readonly final: Effect.Effect<
        ReadonlyArray<UsageReport>,
        PersistenceError
      >;
      readonly handOff: (
        reports: ReadonlyArray<UsageReport>,
      ) => Effect.Effect<void, UsageReportsError>;
      readonly intact: Effect.Effect<void>;
    }) =>
      Effect.suspend(() => {
        // Whether storage may no longer be as it was: the marker is
        // there, or emptying it has begun. Until then a failure leaves
        // everything intact.
        let past = false;
        return Effect.gen(function* () {
          for (const socket of yield* sockets.list()) {
            yield* closeSocket(socket, "This environment was deleted.");
          }
          yield* alarm.clear;
          if ((yield* storage.get<boolean>(goneKey)) === true) {
            past = true;
            const kept = yield* storage.get<unknown>(finalReportsKey);
            return yield* encodeUsageReports(
              yield* decodeUsageReports(kept ?? []),
            );
          }
          const final = yield* steps.final;
          if (final.length > 0) {
            yield* steps.handOff(final).pipe(
              Effect.tapError((error) =>
                Effect.logError(
                  "could not hand a purged environment's usage to the queue",
                  error,
                ),
              ),
              Effect.mapError(
                (error) =>
                  new PersistenceError({
                    operation: "Environment.purge",
                    // Plain text: an error crosses to the caller as
                    // plain data.
                    cause: `the usage queue refused the final reports: ${String(error.cause)}`,
                  }),
              ),
            );
          }
          const reports = yield* encodeUsageReports(final);
          past = true;
          yield* storage.deleteAll;
          yield* storage.putAll({
            [goneKey]: true,
            [finalReportsKey]: reports,
          });
          return reports;
        }).pipe(
          Effect.onError(() =>
            Effect.suspend(() => (past ? Effect.void : steps.intact)),
          ),
        );
      }).pipe(Effect.withSpan("Environment.purge"));

    /**
     * What a purged object answers: `EnvironmentGone` to every call, a
     * plain 404 to an upgrade, and a socket that somehow speaks is
     * closed. Purging again only makes sure of the marker. Every call
     * of `EnvironmentRpc` is here (`satisfies` below checks the names).
     */
    const goneHandlers = {
      fetch: Effect.succeed(
        HttpServerResponse.text("This environment was deleted.", {
          status: 404,
        }),
      ),
      webSocketMessage: (socket: Socket, _message: string | ArrayBuffer) =>
        closeSocket(socket, "This environment was deleted."),
      webSocketClose: (
        socket: Socket,
        _code: number,
        _reason: string,
        _wasClean: boolean,
      ) => closeSocket(socket, "This environment was deleted."),
      webSocketError: (_socket: Socket, _error: unknown) => Effect.void,
      alarm: () => alarm.clear,
      presence: () => gone,
      reviewedPublish: () => gone,
      reviewedTestEvent: () => gone,
      reviewedReplay: () => gone,
      reviewedSubscribe: () => gone,
      reviewedConnect: () => gone,
      publish: (_environmentId: unknown, _input: unknown) => gone,
      receive: (_input: unknown) => gone,
      verifyRequest: (_environmentId: unknown, _id: unknown, _by: unknown) =>
        gone,
      verifyRequests: (
        _environmentId: unknown,
        _query: unknown,
        _by: unknown,
      ) => gone,
      workspace: () => gone,
      testEvent: (_environmentId: unknown, _input: unknown) => gone,
      listRequests: (_query: unknown) => gone,
      setSourceSecret: (_environmentId: unknown, _input: unknown) => gone,
      removeSourceSecret: (_source: unknown) => gone,
      revealDestinationSecret: (
        _environmentId: unknown,
        _destination: unknown,
        _setBy: unknown,
      ) => gone,
      rollDestinationSecret: (_environmentId: unknown, _input: unknown) => gone,
      listSecrets: () => gone,
      resealSecrets: (_environmentId: unknown) => gone,
      secretsKeys: () => gone,
      alertSettings: () => gone,
      setMailAlerts: (_on: unknown) => gone,
      setAlertWebhook: (_environmentId: unknown, _input: unknown) => gone,
      removeAlertWebhook: () => gone,
      testAlert: (_environmentId: unknown) => gone,
      alertWebhook: (_environmentId: unknown) => gone,
      sources: () => gone,
      getRequest: (_id: unknown) => gone,
      requestDeliveries: (_id: unknown) => gone,
      activity: (_window: unknown) => gone,
      listDeliveries: (_query: unknown) => gone,
      countDeliveries: (_query: unknown) => gone,
      getDelivery: (_id: unknown) => gone,
      requestTimeline: (_id: unknown) => gone,
      attempt: (_deliveryId: unknown, _attemptId: unknown) => gone,
      claimDelivery: (_id: unknown) => gone,
      recordAttempt: (_input: unknown) => gone,
      replayDelivery: (_id: unknown, _by: unknown) => gone,
      cancelDelivery: (_id: unknown, _by: unknown) => gone,
      replayDeliveries: (_query: unknown, _by: unknown) => gone,
      listIssues: (_query: unknown) => gone,
      getIssue: (_id: unknown) => gone,
      acknowledgeIssue: (_id: unknown, _by: unknown) => gone,
      resolveIssue: (_id: unknown, _by: unknown) => gone,
      replayRequest: (_id: unknown, _destination: unknown, _by: unknown) =>
        gone,
      applyRouting: (
        _environmentId: unknown,
        _definition: unknown,
        _force: unknown,
      ) => gone,
      connectDestination: (_environmentId: unknown, _input: unknown) => gone,
      subscribe: (_environmentId: unknown, _input: unknown, _by: unknown) =>
        gone,
      getRouting: () => gone,
      pause: () => gone,
      resume: () => gone,
      pausedSince: () => gone,
      applyTerms: (_terms: unknown) => gone,
      settleUsage: (_hours: unknown, _terms?: unknown) => gone,
      usageHours: (_limit: unknown) => gone,
      // The marker is there, so this answers what it keeps.
      purge: () =>
        purgeStorage({
          final: Effect.succeed([]),
          handOff: () => Effect.void,
          intact: Effect.void,
        }),
    } satisfies Record<keyof EnvironmentRpc | RuntimeHandler, unknown>;

    // Read before the database is opened: a purged object must not run
    // its migrations, which would create its tables again.
    if ((yield* storage.get<boolean>(goneKey)) === true) {
      yield* Effect.logInfo("a deleted environment's object woke: it refuses");
      return goneHandlers;
    }

    // Runs when an instance wakes, before it answers any call: pending
    // migrations are applied to this instance's own database first.
    const db = yield* options.openDatabase;

    const DispatchQueueLive = Layer.succeed(DispatchQueue, dispatchQueue);

    // The sweep's wake-up, usage's and retention's: askers of the one
    // alarm, as alerts' is.
    const WakeupLive = Layer.succeed(Wakeup, wakeup);
    const UsageWakeupLive = Layer.succeed(
      UsageWakeup,
      UsageWakeup.of(alarm.usage),
    );
    const RetentionWakeupLive = Layer.succeed(
      RetentionWakeup,
      RetentionWakeup.of(alarm.retention),
    );

    const UsageReportsLive = Layer.succeed(UsageReports, usageReports);

    // The size of this object's SQLite database. A reading, so one that
    // cannot be taken is null, never a failure. Usage reports it, and
    // retention prunes past the ceiling by it.
    const databaseSize = storage.databaseSize.pipe(
      Effect.map((bytes) =>
        Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null,
      ),
      Effect.orElseSucceed(() => null),
    );
    const StorageSizeLive = Layer.succeed(
      StorageSize,
      StorageSize.of({ bytes: databaseSize }),
    );
    const DatabaseSizeLive = Layer.succeed(
      DatabaseSize,
      DatabaseSize.of({ bytes: databaseSize }),
    );

    // Publication runs in a finalizer. Bound even a lookup that never
    // answers so an already stored request can return to its sender.
    const directoryAccess = options.directoryAccess;
    const admitted = (id: EnvironmentId) =>
      directoryAccess
        ? directoryAccess(id).pipe(
            Effect.timeout("1 second"),
            Effect.catchTag("TimeoutError", (cause) =>
              Effect.fail(
                new PersistenceError({ operation: "Directory.exists", cause }),
              ),
            ),
          )
        : Effect.succeed(true);
    // Only a failed directory call can use the narrow settlement fallback.
    // An absent ID or a purge during the call is always a revocation.
    const socketAccess = Effect.gen(function* () {
      if (purged) return "revoked" as const;
      if (!directoryAccess) return "active" as const;
      const id = yield* environmentId;
      if (Option.isNone(id)) return "revoked" as const;
      const allowed = yield* Effect.option(admitted(id.value));
      if (purged) return "revoked" as const;
      if (Option.isNone(allowed)) return "unavailable" as const;
      return allowed.value ? ("active" as const) : ("revoked" as const);
    }).pipe(Effect.orElseSucceed(() => "revoked" as const));

    // Watchers read the change log of this instance's own database.
    const watchers = WatcherSockets.make(
      sockets,
      Effect.map(socketAccess, (access) => access === "active"),
      {
        latest: ChangeLog.latest.pipe(Effect.provideService(Database, db)),
        after: (sequence, limit) =>
          ChangeLog.after(sequence, limit).pipe(
            Effect.provideService(Database, db),
          ),
      },
    );

    // The relay's socket: its own module, beside the typed calls. A
    // watcher's upgrade is handed on to `watchers`.
    const relay = yield* RelaySockets.make(
      sockets,
      watchers.accept,
      watchers.announceListener,
      socketAccess,
    );

    const ListenersLive = Layer.succeed(
      Listeners,
      Listeners.of({
        nudge: relay.nudge,
      }),
    );

    // Where a delivery's destination points now: routing's answer, read
    // each time a delivery is handed out.
    const DestinationsLive = Layer.effect(
      Destinations,
      Effect.map(Effect.service(Routing), (routing) =>
        Destinations.of({
          find: (name, queuedUrl) =>
            routing.current.pipe(
              Effect.map(({ definition, endpointGenerations }) =>
                Option.fromNullishOr(
                  isDestinationName(name) ? definition.target(name) : undefined,
                ).pipe(
                  // Follow ordinary URL corrections, but never turn a queued
                  // HTTP send into a transformation or change its action.
                  Option.filter(
                    (target) =>
                      target.url === queuedUrl ||
                      (!Actions.internal(queuedUrl) &&
                        !Actions.internal(target.url)),
                  ),
                  Option.map((target) => ({
                    ...deliveryTarget(target),
                    endpointGeneration: name.includes(".")
                      ? endpointGenerations?.[name]
                      : undefined,
                  })),
                ),
              ),
            ),
        }),
      ),
    );

    /** Which environment this is, as this instance last knew it. */
    let knownId: EnvironmentId | undefined;

    /** Keeps the identifier a call carried, once per instance. */
    const rememberId = (id: EnvironmentId) =>
      Effect.suspend(() =>
        knownId === id
          ? Effect.void
          : storage.put(environmentIdKey, id).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  knownId = id;
                }),
              ),
            ),
      );

    /**
     * Which environment this is: as kept, or else as its stored requests
     * say (an environment from before it was kept). `None` for one that
     * has stored nothing, and so counted nothing.
     */
    const environmentId = Effect.gen(function* () {
      if (knownId !== undefined) {
        return Option.some(knownId);
      }
      const kept = decodeStoredEnvironmentId(
        yield* storage.get<unknown>(environmentIdKey),
      );
      const found = Option.isSome(kept)
        ? kept
        : yield* RecordedEnvironmentId.read.pipe(
            Effect.provideService(Database, db),
          );
      if (Option.isSome(found)) {
        yield* rememberId(found.value);
      }
      return found;
    });

    /**
     * The headers a delivery is signed with as it is handed out: the
     * signatures context's `Signing`, given what routing says of the
     * request's source now and the verdict the request was stored with.
     * The key is derived from this object's own identifier, which a
     * hand-out does not carry: a delivery has a request, so it is known.
     * Whatever cannot be read fails the hand-out, which then claims
     * nothing (`SigningUnavailable`); what failed is logged here, and the
     * error says only which kind it was.
     */
    const DeliverySigningLive = Layer.effect(
      DeliverySigning,
      Effect.gen(function* () {
        const routing = yield* Routing;
        const signing = yield* Signing;
        return DeliverySigning.of({
          headers: ({ delivery, request, at }) =>
            Effect.gen(function* () {
              const id = yield* environmentId;
              if (Option.isNone(id)) {
                return yield* Effect.fail(
                  new PersistenceError({
                    operation: "Environment.sign",
                    cause: "the environment's identifier is not known",
                  }),
                );
              }
              const { definition } = yield* routing.current;
              const source = request.source;
              // Never turn a historical verdict into a fresh signature under
              // the bot's current key, even if routing switches schemes.
              const pinned =
                options.botSource?.environment === id.value &&
                options.botSource.source === source;
              const scheme =
                !pinned && source !== null && isSourceName(source)
                  ? yield* schemeInForce(definition, source)
                  : undefined;
              const made = yield* signing.headers({
                environmentId: id.value,
                destination: signingName(
                  delivery.destination,
                  delivery.endpointGeneration,
                ),
                deliveryId: delivery.id,
                request: {
                  headers: request.headers,
                  query: request.query,
                  body: request.body,
                },
                source,
                scheme,
                verdict:
                  request.verification === null
                    ? null
                    : {
                        status: request.verification.status,
                        scheme: request.verification.scheme,
                      },
                at,
              });
              return { headers: made.headers, added: made.added };
            }).pipe(
              Effect.tapError((error) =>
                Effect.logError("could not sign a delivery", error),
              ),
              Effect.mapError(
                (error) =>
                  new SigningUnavailable({
                    deliveryId: delivery.id,
                    message: `The delivery could not be signed (${error._tag}). It stays pending and is offered again.`,
                  }),
              ),
            ),
        });
      }),
    );

    // This instance's cipher, on the instance's keys.
    const cipher = yield* AeadCipher.make(secretsKeys).pipe(
      Effect.provide(SecretsCrypto),
    );

    // Alerts, on the same keys as secrets, bound to where they are stored.
    const alertsCipher = yield* AlertsCipher.make(secretsKeys).pipe(
      Effect.provide(SecretsCrypto),
    );

    const AlertQueueLive = Layer.succeed(AlertQueue, alertQueue);

    // An issue held by the rate rule, as it stands when it is told: read
    // from the delivery context's own repository.
    const LiveIssuesLive = Layer.effect(
      LiveIssues,
      Effect.map(Effect.service(IssueRepository), (repository) =>
        LiveIssues.of({
          find: (issueId) =>
            Option.match(decodeStoredIssueId(issueId), {
              onNone: () => Effect.succeed(Option.none<AlertIssue>()),
              onSome: (id) =>
                Effect.map(repository.findById(id), (found) =>
                  Option.map(
                    Option.filter(found, (issue) => issue.isLive),
                    alertIssueOf,
                  ),
                ),
            }),
        }),
      ),
    );

    const alertServices = yield* Layer.build(
      Alerts.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            AlertSettingsRepositorySqlite.layer,
            AlertStateSqlite.layer,
            LiveIssuesLive.pipe(Layer.provide(IssueRepositorySqlite.layer)),
          ),
        ),
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(AlertsCipherPort, alertsCipher),
            AlertQueueLive,
            Layer.succeed(AlertsWakeup, AlertsWakeup.of(alarm.alerts)),
          ),
        ),
        Layer.provide(Layer.succeed(Database, db)),
        Layer.provide(SecretsCrypto),
      ),
    );
    const alerts = Context.get(alertServices, Alerts);

    // Each issue that opened or was resolved, told to alerts once
    // stored. `heard` never fails, and the hand-off is bounded.
    const IssueListenerLive = Layer.succeed(
      IssueListener,
      IssueListener.of({
        heard: (events) => {
          const changes = events.flatMap((event) => {
            const change = changeOf(event);
            return change === null ? [] : [change];
          });
          const first = events[0];
          return first === undefined || changes.length === 0
            ? Effect.void
            : alerts.heard(first.environmentId, changes);
        },
      }),
    );

    const services = yield* Layer.build(
      Layer.mergeAll(
        Requests.layer,
        Deliveries.layer,
        DeliveryReads.layer,
        Replays.layer,
        Cancels.layer,
        Rechecks.layer,
        Pauses.layer,
        ActivityOverview.layer,
        Metering.layer,
        Timelines.layer,
        Issues.layer,
        // Pruning, and the terms it is told, which it reads its days from.
        Limiting.layer.pipe(Layer.provideMerge(Pruning.layer)),
      ).pipe(
        // A delivery is signed as it is handed out, from routing and the
        // secrets: the third place routing and a context meet.
        Layer.provide(DeliverySigningLive),
        Layer.provideMerge(Signing.layer),
        // A test event is signed with the source's secrets in force.
        Layer.provideMerge(TestEvents.layer),
        // Verifying and signing read the secrets.
        Layer.provideMerge(Verification.layer),
        Layer.provideMerge(Secrets.layer),
        // Resuming asks the sweep for its wake-up: one sweep for both.
        Layer.provideMerge(Sweep.layer),
        // Routing is one of the services, and the delivery context's
        // `Destinations` reads it.
        Layer.provide(DestinationsLive),
        Layer.provideMerge(Routing.layer),
        // How long history is kept: from the limits told, which it reads
        // from the same repository `Limiting` writes, and the setting.
        Layer.provide(RetentionPolicyLive),
        Layer.provide(
          Layer.mergeAll(
            RequestRepositorySqlite.layer,
            DeliveryRepositorySqlite.layer,
            IssueRepositorySqlite.layer,
            DeliveryHistorySqlite.layer,
            RoutingRepositorySqlite.layer,
            StatsRepositorySqlite.layer,
            PauseRepositorySqlite.layer,
            MeterRepositorySqlite.layer,
            SecretRepositorySqlite.layer,
            LimitsRepositorySqlite.layer,
          ),
        ),
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(Cipher, cipher),
            DispatchQueueLive,
            ListenersLive,
            WakeupLive,
            RetryPolicyLive,
            UsageReportsLive,
            UsageWakeupLive,
            StorageSizeLive,
            DatabaseSizeLive,
            FlushPolicy.layerWith(flushSchedule),
            // Alerts are told of each issue that opened or was resolved.
            IssueListenerLive,
            // When to prune what aged out.
            RetentionWakeupLive,
          ),
        ),
        Layer.provide(Layer.succeed(Database, db)),
        // The HMAC a webhook's signature is checked, and a delivery
        // signed, with.
        Layer.provide(SecretsCrypto),
      ),
    );
    const requests = Context.get(services, Requests);
    const deliveries = Context.get(services, Deliveries);
    const deliveryReads = Context.get(services, DeliveryReads);
    const replays = Context.get(services, Replays);
    const cancels = Context.get(services, Cancels);
    const rechecks = Context.get(services, Rechecks);
    const timelines = Context.get(services, Timelines);
    const testEvents = Context.get(services, TestEvents);
    const sweep = Context.get(services, Sweep);
    const pauses = Context.get(services, Pauses);
    const routing = Context.get(services, Routing);
    const activity = Context.get(services, ActivityOverview);
    const metering = Context.get(services, Metering);
    const secrets = Context.get(services, Secrets);
    const verification = Context.get(services, Verification);
    const issues = Context.get(services, Issues);
    const pruning = Context.get(services, Pruning);
    const limiting = Context.get(services, Limiting);

    /**
     * Something may have been counted: asks for usage's wake-up. Never
     * fails, and touches no storage when the wake-up is already asked
     * for (`Alarm.ts`), so it can follow every webhook.
     */
    const counted = metering.counted.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("could not ask to report usage", cause),
      ),
    );

    // The first webhook and the first delivery delivered, each told once
    // for good. What this instance did not store came before it.
    const milestones = Milestones.make({
      storage: {
        get: (key) => storage.get<unknown>(key),
        put: (key, value) => storage.put(key, value),
      },
      startedAt: yield* DateTime.now,
      ofRequest: (id) =>
        Firsts.ofRequest(id).pipe(Effect.provideService(Database, db)),
      ofDelivery: (id) =>
        Firsts.ofDelivery(id).pipe(Effect.provideService(Database, db)),
      notices,
    });

    // Every attempt recorded, by the dispatcher or a machine, may be the
    // first delivery delivered.
    const attempts = Deliveries.of({
      ...deliveries,
      recordAttempt: (input, by) =>
        deliveries
          .recordAttempt(input, by)
          .pipe(
            Effect.tap(({ delivery, ignored }) =>
              ignored ? Effect.void : milestones.attempted(delivery),
            ),
          ),
    });

    /**
     * The environment a call that encrypts or decrypts says it is for,
     * kept as `receive`'s is. Its key is derived from the identifier, so
     * an object that knows itself as another is a bug, never something
     * to encrypt under.
     */
    const ownId = (carried: EnvironmentId) =>
      Effect.gen(function* () {
        const known = yield* environmentId;
        if (Option.isSome(known) && known.value !== carried) {
          return yield* Effect.die(
            new Error(`the object of ${known.value} was called for ${carried}`),
          );
        }
        yield* rememberId(carried);
        return carried;
      });

    /** A destination's name, if the routing in force has it. */
    const destinationInRouting = (name: string) =>
      Effect.gen(function* () {
        const { definition, endpointGenerations } = yield* routing.current;
        if (!isDestinationName(name) || definition.target(name) === undefined) {
          return yield* new DestinationNotFound({ name });
        }
        return {
          name,
          key: signingName(
            name,
            name.includes(".") ? endpointGenerations?.[name] : undefined,
          ),
        };
      });

    // Present only the active subscriber's key. A retired key is still
    // available internally to sign the original delivery on replay.
    const visibleSecrets = Effect.gen(function* () {
      const current = yield* routing.current;
      const active = new Map(
        Object.keys(current.definition.destinations).map((name) => [
          signingName(
            name,
            name.includes(".")
              ? current.endpointGenerations?.[name]
              : undefined,
          ),
          name,
        ]),
      );
      return (yield* secrets.list).flatMap((summary) => {
        if (summary.kind !== "destination" || !summary.name.includes("."))
          return [summary];
        const name = active.get(summary.name);
        return name === undefined
          ? []
          : [new SecretSummary({ ...summary, name })];
      });
    });

    /**
     * Usage's part of the alarm: one report if one is due. Nothing here
     * fails the alarm, which Cloudflare runs again only six times: a
     * report that could not be made is logged, and usage asks to be
     * woken again after the flush interval.
     */
    const reportUsage = Effect.gen(function* () {
      const id = yield* environmentId;
      if (Option.isNone(id)) {
        yield* Effect.logInfo(
          "usage not reported: the object has stored nothing yet",
        );
        return;
      }
      const reported = yield* metering.report(id.value);
      yield* Effect.annotateCurrentSpan({
        "durablehooks.usage.hours": reported.sent.length,
        "durablehooks.usage.refused": reported.refused,
      });
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          yield* Effect.logError("could not report usage", cause);
          const now = yield* DateTime.now;
          yield* alarm.usage.noLaterThan(
            DateTime.addDuration(now, flushSchedule.interval),
          );
        }),
      ),
      Effect.withSpan("Environment.reportUsage"),
    );

    // The wake-up asked for through `Wakeup`, which the runtime calls as
    // `alarm`: one sweep, and a line for each kind of thing it did. A
    // failure is a defect, rethrown so Cloudflare runs the alarm again,
    // backing off between tries.
    const sweepOnAlarm = Effect.fn("Environment.alarm")(function* () {
      const swept = yield* sweep.run.pipe(Effect.orDie);
      yield* Effect.annotateCurrentSpan({
        "durablehooks.sweep.requeued": swept.requeued.length,
        "durablehooks.sweep.offered": swept.offered.length,
        "durablehooks.sweep.given_up": swept.givenUp.length,
      });
      if (swept.requeued.length > 0) {
        yield* Effect.logInfo("sweep queued pending deliveries again", {
          count: swept.requeued.length,
        });
      }
      if (swept.offered.length > 0) {
        yield* Effect.logInfo("sweep told the listener of deliveries", {
          count: swept.offered.length,
        });
      }
      if (swept.givenUp.length > 0) {
        yield* Effect.logInfo("sweep failed deliveries no machine took", {
          count: swept.givenUp.length,
        });
        // A delivery given up on is counted as failed.
        yield* counted;
      }
    });

    // Alerts' part of the alarm: issues held by the rate rule whose
    // window is over are told. Never fails the alarm.
    const alertsDue = Effect.gen(function* () {
      const id = yield* environmentId;
      if (Option.isSome(id)) {
        yield* alerts.due(id.value);
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("could not tell alerts that were due", cause),
      ),
      Effect.withSpan("Environment.alertsDue"),
    );

    // Retention's part of the alarm: what has aged out is pruned, a batch
    // at a time. Never fails the alarm: a run that could not be made is
    // logged, and asks to be woken again within the hour.
    const pruneOnAlarm = Effect.gen(function* () {
      const pruned = yield* pruning.run;
      if (pruned.requests > 0) {
        yield* Effect.logInfo("retention pruned requests that aged out", {
          requests: pruned.requests,
          deliveries: pruned.deliveries,
        });
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          yield* Effect.logError("could not prune what aged out", cause);
          const now = yield* DateTime.now;
          yield* alarm.retention.noLaterThan(
            DateTime.addDuration(now, Retention.atMostEvery),
          );
        }),
      ),
      Effect.withSpan("Environment.prune"),
    );

    // One line each time an instance starts: in a log, a line between two
    // calls means the object was evicted in between, which is how the
    // integration tests know that an eviction they waited for happened.
    yield* Effect.logInfo(`environment object started: ${options.objectId}`);

    // An alarm that was lost, or never set because the instance stopped
    // between storing a delivery and asking, is set again here.
    yield* sweep.schedule.pipe(
      Effect.catch((error) =>
        Effect.logError("could not schedule the sweep on start", error),
      ),
    );
    // And alerts': issues held when an earlier instance stopped.
    yield* alerts.schedule;
    // And usage's: hours an earlier instance counted, or sent and never
    // heard back about, are reported.
    yield* metering.schedule.pipe(
      Effect.catch((error) =>
        Effect.logError("could not schedule usage on start", error),
      ),
    );
    // And retention's: requests stored by an instance that stopped before
    // it asked, and what has aged out since. Nothing with no retention.
    yield* pruning.schedule.pipe(
      Effect.catch((error) =>
        Effect.logError("could not schedule retention on start", error),
      ),
    );

    /**
     * Set by `purge`: from then on this instance answers as one
     * constructed from the marker does, until it is evicted.
     */
    const workspaceLock = yield* Semaphore.make(1);
    let purged = false;
    const refuseIfPurged = <A, E, R>(
      live: Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E | EnvironmentGone, R> =>
      Effect.suspend((): Effect.Effect<A, E | EnvironmentGone, R> =>
        purged ? gone : live,
      );

    /**
     * Sends watchers what was written: after every call and handler that
     * can write to the change log, however it ended. Never fails, and
     * costs one `getWebSockets` when nobody watches.
     */
    const publish = Effect.suspend(() =>
      purged ? Effect.void : watchers.publish,
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("could not send watchers the change log", cause),
      ),
    );
    const published = <A, E, R>(
      call: Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E, R> => Effect.ensuring(call, publish);

    /**
     * Receives one webhook, from ingest or as a test event: one path for
     * both, so a test event is checked, counted, logged and announced
     * exactly as a webhook is. `receivedAt` is the moment of receipt,
     * which a signature's timestamp is read against and the request is
     * stored with. The caller has checked the environment is accepting.
     */
    const receiveIncoming = (
      incoming: IncomingRequest,
      options: {
        readonly test: boolean;
        readonly receivedAt: DateTime.Utc;
        readonly expectedVersion?: number | undefined;
      },
    ) =>
      Effect.gen(function* () {
        yield* rememberId(incoming.environmentId);
        // Where this webhook goes, and who sends it there, is routing's
        // answer, taken as it stands now. Who sends each delivery is
        // fixed with it; where it goes is read again when it is sent.
        const { definition, version } = yield* routing.current;
        yield* checkVersion(version, options.expectedVersion);
        const named = sourceOf(incoming.path);
        const source = Option.getOrNull(named);
        // How routing says the source is verified, if it does.
        const scheme = Option.isSome(named)
          ? yield* schemeInForce(definition, named.value)
          : undefined;
        const verdict =
          scheme === undefined || source === null
            ? null
            : yield* verdictOf(
                scheme,
                yield* verification.check({
                  environmentId: incoming.environmentId,
                  source,
                  scheme,
                  request: {
                    headers: incoming.headers,
                    query: incoming.query,
                    body: incoming.body,
                  },
                  at: options.receivedAt,
                }),
              );
        // Ingress resolved the slug or inbox before reading the body.
        // Reauthorize the original ID after verification, just before storage.
        if (!(yield* admitted(incoming.environmentId))) return yield* gone;
        if (purged) return yield* gone;
        // Both signature verification and directory access can yield to a
        // routing change. A reviewed test must still refer to the same route.
        if (options.expectedVersion !== undefined)
          yield* checkVersion(
            (yield* routing.current).version,
            options.expectedVersion,
          );
        const received = yield* requests.receive({
          ...incoming,
          source,
          // Held: sent nowhere. `Requests.receive` holds the line too,
          // whatever it is given.
          targets: verdict?.held ? [] : targetsOf(definition, version, source),
          verification: verdict,
          test: options.test,
          receivedAt: options.receivedAt,
        });
        yield* counted;
        // Past the storage ceiling, retention is asked to run now.
        yield* pruning.checkSize;
        // A test event, or a webhook held, is not the first webhook.
        yield* milestones.received(received);
        return received;
      });

    /**
     * A held request checked again, as one arriving now is checked when
     * it arrives: with what routing says of its source now and the
     * secrets in force now, but its timestamp read against when it
     * arrived, never against now. A source that no longer verifies
     * gives no verdict, and releases it. Where routing sends the source
     * now is where its deliveries go, if it is released.
     */
    const judge =
      (environmentId: EnvironmentId) => (request: ReceivedRequest) =>
        Effect.gen(function* () {
          const { definition, version } = yield* routing.current;
          const source =
            request.source !== null && isSourceName(request.source)
              ? request.source
              : undefined;
          const scheme =
            source === undefined
              ? undefined
              : yield* schemeInForce(definition, source);
          const verdict =
            scheme === undefined || source === undefined
              ? null
              : yield* verdictOf(
                  scheme,
                  yield* verification.check({
                    environmentId,
                    source,
                    scheme,
                    request: {
                      headers: request.headers,
                      query: request.query,
                      body: request.body,
                    },
                    at: request.receivedAt,
                  }),
                );
          return {
            verification: verdict,
            targets: targetsOf(definition, version, request.source),
          };
        });

    const listenerMessage = (socket: Socket, message: string | ArrayBuffer) =>
      published(
        relay
          .webSocketMessage(socket, message)
          .pipe(
            Effect.provideService(Deliveries, attempts),
            Effect.ensuring(counted),
          ),
      );

    const handlers = {
      // The runtime's handlers for the relay socket, which only the runtime
      // calls. Not type-checked against anything: see `RelaySockets.ts`.
      fetch: Effect.gen(function* () {
        if (purged) return yield* goneHandlers.fetch;
        if (options.directoryAccess) {
          // The API routes this exact path to its authorized object. Keep
          // the ID even on an empty object before its first request.
          const request = yield* HttpServerRequest.HttpServerRequest;
          const path = decodeRelayPath(
            new URL(request.url, "http://environment").pathname,
          );
          if (Option.isNone(path))
            return HttpServerResponse.empty({ status: 403 });
          yield* rememberId(path.value[1]);
          if (purged) return yield* goneHandlers.fetch;
        }
        return yield* relay.fetch;
      }),
      webSocketMessage: (socket: Socket, message: string | ArrayBuffer) =>
        Effect.suspend(() =>
          purged
            ? goneHandlers.webSocketMessage(socket, message)
            : Effect.flatMap(watchers.isWatcher(socket), (watcher) =>
                watcher
                  ? watchers.webSocketMessage(socket, message)
                  : listenerMessage(socket, message),
              ),
        ),
      webSocketClose: relay.webSocketClose,
      webSocketError: relay.webSocketError,
      presence: () =>
        refuseIfPurged(relay.presence.pipe(Effect.flatMap(encodePresence))),
      // The sweep every time; usage's report, held alerts and pruning
      // when each one's own time has come.
      alarm: () =>
        Effect.suspend(() =>
          purged
            ? goneHandlers.alarm()
            : published(
                alarm.fired({
                  sweep: sweepOnAlarm(),
                  report: reportUsage,
                  alerts: alertsDue,
                  retention: pruneOnAlarm,
                }),
              ),
        ),
      pause: () =>
        published(
          refuseIfPurged(pauses.pause.pipe(Effect.flatMap(encodeSince))),
        ),
      resume: () => published(refuseIfPurged(pauses.resume)),
      // One reusable test configuration per environment. A repeated claim
      // cannot overwrite later edits, even after a lost response.
      workspace: (input: unknown, create: boolean) =>
        workspaceLock.withPermits(1)(
          refuseIfPurged(
            Effect.gen(function* () {
              const previous = yield* decode(WorkspaceWire)(
                (yield* storage.get("test-workspace")) ?? null,
              );
              if (input === null) return previous;
              const next = yield* decode(WorkspaceWire)(input);
              if (!next || (previous && previous.address !== next.address))
                return null;
              if (create && previous) return previous;
              yield* refuseIfPurged(storage.put("test-workspace", next));
              return next;
            }),
          ),
        ),
      pausedSince: () =>
        refuseIfPurged(
          pauses.pausedSince.pipe(
            Effect.map(Option.getOrNull),
            Effect.flatMap(encodePausedSince),
          ),
        ),
      purge: () =>
        Effect.suspend(() => {
          // Before anything is awaited, so no call that comes after it
          // is answered from the storage being emptied.
          purged = true;
          return purgeStorage({
            final: Effect.flatMap(environmentId, (id) =>
              Option.isNone(id) ? Effect.succeed([]) : metering.final(id.value),
            ),
            handOff: usageReports.send,
            // Failed with storage untouched: this instance answers again,
            // and asks for the wake-ups the purge took back.
            intact: Effect.gen(function* () {
              purged = false;
              yield* sweep.schedule;
              yield* metering.schedule;
              yield* pruning.schedule;
            }).pipe(
              Effect.catch((error) =>
                Effect.logError(
                  "could not schedule again after a failed purge",
                  error,
                ),
              ),
            ),
          });
        }),
      // The terms kept and acted on, if the meter sent any, then the
      // hours settled: settled hours are never reported again, so terms
      // that could not be kept must leave the report to come back with
      // the next ones.
      applyTerms: (terms: unknown) =>
        refuseIfPurged(
          Effect.gen(function* () {
            const told = yield* decodeTerms(terms);
            if (told !== undefined)
              yield* limiting.tell(
                limitsOf(told),
                told.decidedAt,
                told.revision === undefined || told.periodStart === undefined
                  ? {}
                  : { revision: told.revision, periodStart: told.periodStart },
              );
          }),
        ),
      settleUsage: (hours: unknown, terms?: unknown) =>
        refuseIfPurged(
          Effect.gen(function* () {
            const settled = yield* decodeSettledHours(hours);
            const told = yield* decodeTerms(terms);
            if (told !== undefined) {
              yield* limiting.tell(
                limitsOf(told),
                told.decidedAt,
                told.revision === undefined || told.periodStart === undefined
                  ? {}
                  : { revision: told.revision, periodStart: told.periodStart },
              );
            }
            yield* metering.settle(settled);
          }),
        ),
      usageHours: (limit: unknown) =>
        refuseIfPurged(
          decodeUsageHoursLimit(limit).pipe(
            Effect.flatMap(metering.recent),
            Effect.flatMap(encodeMeterHours),
          ),
        ),
      publish: (
        expectedVersion: number | undefined,
        environmentId: unknown,
        input: unknown,
        route?: unknown,
      ) =>
        published(
          refuseIfPurged(
            Effect.gen(function* () {
              const id = yield* ownId(
                yield* decodeEnvironmentId(environmentId),
              );
              const event = yield* decode(Publication)(input);
              const origin =
                route === undefined
                  ? undefined
                  : yield* decode(RouteOrigin)(route);
              const { definition, endpointGenerations, version } =
                yield* routing.current;
              yield* checkVersion(version, expectedVersion);
              // New subscribers never inherit a transformation that was
              // already queued when they joined, including reused names.
              const matching = definition
                .subscribers(event.recipient, event.type)
                .filter(
                  (target) =>
                    !origin ||
                    (origin.queuedSubscribers.includes(target.destination) &&
                      (endpointGenerations?.[target.destination] ?? 0) <=
                        origin.queuedVersion),
                );
              const routeKey = (approved: boolean) =>
                JSON.stringify([
                  approved ? "github-bot" : "github",
                  event.recipient,
                  event.id,
                ]);
              const publishKey = origin
                ? routeKey(!!origin.approval)
                : JSON.stringify([event.recipient, event.id]);
              const prior =
                origin && event.recipient === "team"
                  ? { key: routeKey(!origin.approval), parent: origin.parent }
                  : undefined;
              const body = new TextEncoder().encode(bodyOf(event));
              // Slack approval belongs to that subscriber alone. A bot
              // refusal cannot prevent an independent HTTP delivery.
              const subscribers =
                origin && !origin.approval
                  ? matching.filter((t) => !Actions.internal(t.url))
                  : matching;
              // A stale attempt may recover a committed receipt, never insert.
              // The ordinary insert checks for duplicates in its transaction.
              const publication = {
                environmentId: id,
                method: "POST" as const,
                path: "/@" + event.recipient,
                query: "",
                source: "@" + event.recipient,
                publishKey,
                ...(prior ? { prior } : {}),
                headers: {
                  "content-type": "application/json",
                  ...(origin === undefined
                    ? {}
                    : {
                        "x-durablehooks-parent": origin.parent,
                        ...(origin.approval
                          ? { "x-durablehooks-approval": origin.approval }
                          : {}),
                      }),
                },
                body,
                targets: subscribers.map((target) => ({
                  ...deliveryTarget(target),
                  endpointGeneration: endpointGenerations?.[target.destination],
                })),
                verification: null,
                test: false,
              };
              const received = !origin
                ? yield* requests.receive(publication)
                : version !== origin.version || !subscribers.length
                  ? yield* requests.publication(publishKey, body, prior)
                  : yield* requests.receiveClaimed(publication, {
                      parent: origin.parent,
                      claimId: origin.claimId,
                      deliveryId: origin.deliveryId,
                      exclusive: subscribers
                        .filter((t) => Actions.internal(t.url))
                        .map((t) => t.destination),
                    });
              if (!received)
                return yield* new EventConflict({
                  message:
                    matching.length && !subscribers.length
                      ? "This webhook is not approved for Slack."
                      : "Routing changed or no original subscriber matches.",
                });
              if (received.duplicate === "conflict")
                return yield* new EventConflict({
                  message:
                    "This recipient already has a different event with that ID.",
                });
              if (!received.duplicate) {
                yield* counted;
                yield* pruning.checkSize;
              }
              if (received.sharedConflict)
                return yield* new EventConflict({
                  message: `HTTP content conflicts with an earlier event. Slack delivery recorded on ${received.request.id}.`,
                });
              return yield* encodeReceived(received);
            }),
          ),
        ),
      receive: (input: unknown) =>
        published(
          refuseIfPurged(
            Effect.gen(function* () {
              const incoming = yield* decodeIncoming(input);
              // A paused environment refuses before a signature is
              // checked: no secret is decrypted for a webhook that will
              // not be taken, and a key that cannot be read does not
              // turn the 403 into a 503. Nor while the terms refuse a
              // sender's webhooks. `Requests.receive` checks too.
              yield* requests.accepting({ test: false });
              const received = yield* receiveIncoming(incoming, {
                test: false,
                receivedAt: yield* DateTime.now,
              }).pipe(Effect.catchTag("RoutingAhead", Effect.die));
              return yield* encodeReceived(received);
            }),
          ),
        ),
      // Checking held requests again: published, since each check is
      // logged, and counted, since a request released is.
      verifyRequest: (environmentId: unknown, id: unknown, by: unknown) =>
        published(
          refuseIfPurged(
            Effect.gen(function* () {
              const own = yield* ownId(
                yield* decodeEnvironmentId(environmentId),
              );
              const checked = yield* rechecks.checkAgain(
                yield* decodeRequestId(id),
                judge(own),
                yield* decodeBy(by),
              );
              yield* counted;
              // Released, it is taken now, and may be the first webhook.
              yield* milestones.released(own, [checked], yield* DateTime.now);
              return yield* encodeCheckedAgain(checked);
            }),
          ),
        ),
      verifyRequests: (environmentId: unknown, query: unknown, by: unknown) =>
        published(
          refuseIfPurged(
            Effect.gen(function* () {
              const own = yield* ownId(
                yield* decodeEnvironmentId(environmentId),
              );
              const batch = yield* rechecks.checkAgainMatching(
                yield* decodeCheckAgainQuery(query),
                judge(own),
                yield* decodeBy(by),
              );
              yield* counted;
              yield* milestones.released(
                own,
                batch.checked,
                yield* DateTime.now,
              );
              return yield* encodeCheckedAgainBatch(batch);
            }),
          ),
        ),
      // A test event: signed with the source's own secret, then received
      // exactly as a webhook from ingest is, marked as a test. Its answer
      // is what was received, never the headers it was signed with.
      testEvent: (
        expectedVersion: number | undefined,
        environmentId: unknown,
        input: unknown,
      ) =>
        published(
          refuseIfPurged(
            Effect.gen(function* () {
              const own = yield* ownId(
                yield* decodeEnvironmentId(environmentId),
              );
              const event = yield* decodeTestEvent(input);
              const source = yield* decodeSourceName(event.source);
              // Refused while paused before anything is decrypted, as a
              // webhook is; never for the terms, which the call does not
              // say.
              yield* requests
                .accepting({ test: true })
                .pipe(
                  Effect.catchTag("AllowanceReached", (refused) =>
                    Effect.die(refused),
                  ),
                );
              const receivedAt = yield* DateTime.now;
              const { definition, version } = yield* routing.current;
              yield* checkVersion(version, expectedVersion);
              const signed = yield* testEvents.sign({
                environmentId: own,
                source,
                scheme: yield* schemeInForce(definition, source),
                // Names as headers arrive: lower case.
                request: {
                  headers: Object.fromEntries(
                    Object.entries(event.headers).map(([name, value]) => [
                      name.toLowerCase(),
                      value,
                    ]),
                  ),
                  body: event.body,
                },
                at: receivedAt,
                fault: event.fault,
              });
              const received = yield* receiveIncoming(
                {
                  environmentId: own,
                  method: "POST",
                  path: `/${source}`,
                  query: "",
                  headers: signed.headers,
                  body: signed.body,
                },
                { test: true, receivedAt, expectedVersion },
              ).pipe(
                // Never for a test event, which the terms do not refuse:
                // the call does not say them.
                Effect.catchTags({
                  AllowanceReached: (refused) => Effect.die(refused),
                  HeldNotKept: (dropped) => Effect.die(dropped),
                }),
              );
              return yield* encodeReceived(received);
            }),
          ),
        ),
      listRequests: (query: unknown) =>
        refuseIfPurged(
          decodeRequestsQuery(query).pipe(
            Effect.flatMap(requests.list),
            Effect.flatMap(encodeRequestPage),
          ),
        ),
      getRequest: (id: unknown) =>
        refuseIfPurged(
          decodeRequestId(id).pipe(
            Effect.flatMap(requests.get),
            Effect.flatMap(encodeRequest),
          ),
        ),
      requestDeliveries: (id: unknown) =>
        refuseIfPurged(
          decodeRequestId(id).pipe(
            Effect.flatMap(deliveryReads.ofRequest),
            Effect.flatMap(encodeDeliveryDetails),
          ),
        ),
      activity: (window: unknown) =>
        refuseIfPurged(
          decodeWindow(window).pipe(
            Effect.flatMap(activity.over),
            Effect.flatMap(encodeActivity),
          ),
        ),
      listDeliveries: (query: unknown) =>
        refuseIfPurged(
          decodeDeliveriesQuery(query).pipe(
            Effect.flatMap(deliveryReads.list),
            Effect.flatMap(encodeDeliveryPage),
          ),
        ),
      countDeliveries: (query: unknown) =>
        refuseIfPurged(
          decodeCountQuery(query).pipe(
            Effect.flatMap(deliveryReads.count),
            Effect.flatMap(encodeDeliveryCount),
          ),
        ),
      getDelivery: (id: unknown) =>
        refuseIfPurged(
          decodeDeliveryId(id).pipe(
            Effect.flatMap(deliveryReads.get),
            Effect.flatMap(encodeDeliveryDetail),
          ),
        ),
      // The timeline's reads write nothing, so they are not published.
      requestTimeline: (id: unknown) =>
        refuseIfPurged(
          decodeRequestId(id).pipe(
            Effect.flatMap(timelines.read),
            Effect.flatMap(encodeTimeline),
          ),
        ),
      attempt: (deliveryId: unknown, attemptId: unknown) =>
        refuseIfPurged(
          Effect.all([
            decodeDeliveryId(deliveryId),
            decodeAttemptId(attemptId),
          ]).pipe(
            Effect.flatMap(([delivery, attempt]) =>
              timelines.attempt(delivery, attempt),
            ),
            Effect.flatMap(encodeAttemptDetail),
          ),
        ),
      claimDelivery: (id: unknown, supportsClaims?: unknown) =>
        published(
          refuseIfPurged(
            decodeDeliveryId(id).pipe(
              // An older dispatcher cannot echo a claim ID. Leave the job
              // pending for the sweep instead of making an unrecordable send.
              Effect.flatMap((deliveryId) =>
                supportsClaims === true
                  ? deliveries.claim(deliveryId)
                  : Effect.succeed(Option.none()),
              ),
              Effect.flatMap(
                Option.match({
                  onNone: () => Effect.succeed(null),
                  onSome: encodeJob,
                }),
              ),
            ),
          ),
        ),
      recordAttempt: (input: unknown) =>
        published(
          refuseIfPurged(
            decodeAttempt(input).pipe(
              // Only the dispatcher calls this; a machine reports over the
              // relay's socket.
              Effect.flatMap((attempt) =>
                attempts
                  .recordAttempt(attempt, "dispatch")
                  .pipe(Effect.map((report) => report.delivery)),
              ),
              Effect.tap(() => counted),
              Effect.flatMap(encodeDelivery),
            ),
          ),
        ),
      replayDelivery: (
        expectedVersion: number | undefined,
        id: unknown,
        by: unknown,
      ) =>
        published(
          refuseIfPurged(
            Effect.all([decodeDeliveryId(id), decodeBy(by)]).pipe(
              Effect.tap(() =>
                expectedVersion === undefined
                  ? Effect.void
                  : routing.current.pipe(
                      Effect.flatMap(({ version }) =>
                        checkVersion(version, expectedVersion),
                      ),
                    ),
              ),
              Effect.flatMap(([delivery, asked]) =>
                replays.replay(delivery, asked),
              ),
              Effect.flatMap(encodeDelivery),
            ),
          ),
        ),
      // Paused or not: a person cleaning up. It counts nothing, so asks
      // for no usage wake-up.
      cancelDelivery: (id: unknown, by: unknown) =>
        published(
          refuseIfPurged(
            Effect.all([decodeDeliveryId(id), decodeBy(by)]).pipe(
              Effect.flatMap(([delivery, asked]) =>
                cancels.cancel(delivery, asked),
              ),
              Effect.flatMap(encodeDelivery),
            ),
          ),
        ),
      // Reading issues writes nothing, so it is not published.
      listIssues: (query: unknown) =>
        refuseIfPurged(
          decodeIssuesQuery(query).pipe(
            Effect.flatMap(issues.list),
            Effect.flatMap(encodeIssuePage),
          ),
        ),
      getIssue: (id: unknown) =>
        refuseIfPurged(
          decodeIssueId(id).pipe(
            Effect.flatMap(issues.get),
            Effect.flatMap(encodeIssue),
          ),
        ),
      acknowledgeIssue: (id: unknown, by: unknown) =>
        published(
          refuseIfPurged(
            Effect.all([decodeIssueId(id), decodeText(by)]).pipe(
              Effect.flatMap(([issue, asked]) =>
                issues.acknowledge(issue, asked),
              ),
              Effect.flatMap(encodeIssue),
            ),
          ),
        ),
      resolveIssue: (id: unknown, by: unknown) =>
        published(
          refuseIfPurged(
            Effect.all([decodeIssueId(id), decodeText(by)]).pipe(
              Effect.flatMap(([issue, asked]) => issues.resolve(issue, asked)),
              Effect.flatMap(encodeIssue),
            ),
          ),
        ),
      replayDeliveries: (query: unknown, by: unknown) =>
        published(
          refuseIfPurged(
            Effect.all([decodeReplayQuery(query), decodeBy(by)]).pipe(
              Effect.flatMap(([replayQuery, asked]) =>
                replays.replayMatching(replayQuery, asked),
              ),
              Effect.flatMap(encodeReplayed),
            ),
          ),
        ),
      replayRequest: (id: unknown, destination: unknown, by: unknown) =>
        published(
          refuseIfPurged(
            Effect.gen(function* () {
              const requestId = yield* decodeRequestId(id);
              const only = yield* decodeDestinationName(destination);
              // Where the request goes now is routing's answer for the source
              // it came from, as for a webhook received now.
              const request = yield* requests.get(requestId);
              const { definition, version } = yield* routing.current;
              const targets = targetsOf(
                definition,
                version,
                request.source,
              ).filter(
                (target) => only === null || target.destination === only,
              );
              const replayed = yield* replays.replayRequest(
                { id: requestId, targets },
                yield* decodeBy(by),
              );
              return yield* encodeDeliveries(replayed);
            }).pipe(
              // A delivery it created is counted, and nothing may
              // follow to ask for the report: paused, it is not sent.
              Effect.ensuring(counted),
            ),
          ),
        ),
      applyRouting: (environmentId: unknown, write: unknown, force: unknown) =>
        published(
          refuseIfPurged(
            Effect.all({
              environmentId: decodeEnvironmentId(environmentId),
              write: decodeWrite(write),
              force: decodeForce(force),
            }).pipe(
              Effect.map(({ environmentId, write, force }) => ({
                environmentId,
                ...("expectedVersion" in write ? write : { definition: write }),
                ...(force === true ? { force: true } : {}),
              })),
              // The last line: the API checks the same, and a caller
              // that skips it is refused here, before anything changes.
              Effect.tap((input) => checkSources(input.definition)),
              Effect.tap((input) => rememberId(input.environmentId)),
              Effect.flatMap(routing.apply),
              Effect.flatMap(encodeRouting),
            ),
          ),
        ),
      subscribe: (
        expectedVersion: number | undefined,
        environmentId: unknown,
        input: unknown,
        by: unknown,
      ) =>
        published(
          refuseIfPurged(
            Effect.gen(function* () {
              const id = yield* ownId(
                yield* decodeEnvironmentId(environmentId),
              );
              return yield* encodeRouting(
                yield* routing.subscribe(
                  id,
                  yield* decode(Subscription)(input),
                  yield* decodeText(by),
                  expectedVersion,
                ),
              );
            }),
          ),
        ),
      connectDestination: (
        expectedVersion: number | undefined,
        environmentId: unknown,
        input: unknown,
      ) =>
        published(
          refuseIfPurged(
            Effect.all({
              environmentId: decodeEnvironmentId(environmentId),
              input: decodeConnect(input),
            }).pipe(
              Effect.tap(({ environmentId: id }) => rememberId(id)),
              Effect.flatMap(({ environmentId: id, input: asked }) =>
                routing.connect({
                  environmentId: id,
                  ...asked,
                  expectedVersion,
                }),
              ),
              Effect.flatMap(encodeConnected),
            ),
          ),
        ),
      getRouting: () =>
        refuseIfPurged(routing.current.pipe(Effect.flatMap(encodeRouting))),
      setSourceSecret: (environmentId: unknown, input: unknown) =>
        published(
          refuseIfPurged(
            Effect.gen(function* () {
              const id = yield* ownId(
                yield* decodeEnvironmentId(environmentId),
              );
              const setting = yield* decodeSetSourceSecret(input);
              const source = yield* decodeSourceName(setting.source);
              const secret = SigningSecret.make(setting.secret);
              const { definition } = yield* routing.current;
              yield* checkSourceSecret(definition, source, secret);
              const summary = yield* secrets.setSource({
                environmentId: id,
                name: source,
                ...(setting.initial ? { initial: true } : {}),
                ...(setting.reservationVersion !== undefined
                  ? { reservationVersion: setting.reservationVersion }
                  : {}),
                secret,
                keepPreviousSeconds: setting.keepPreviousSeconds,
                setBy: setting.setBy,
              });
              return yield* encodeSecretSummary(summary);
            }),
          ),
        ),
      removeSourceSecret: (source: unknown) =>
        published(
          refuseIfPurged(
            decodeSourceName(source).pipe(Effect.flatMap(secrets.removeSource)),
          ),
        ),
      // Published: the first reveal makes the secret, and logs it.
      revealDestinationSecret: (
        environmentId: unknown,
        destination: unknown,
        setBy: unknown,
      ) =>
        published(
          refuseIfPurged(
            Effect.gen(function* () {
              const id = yield* ownId(
                yield* decodeEnvironmentId(environmentId),
              );
              const { name, key } = yield* destinationInRouting(
                yield* decodeText(destination),
              );
              const revealed = yield* secrets.revealDestination({
                environmentId: id,
                name: key,
                setBy: yield* decodeText(setBy),
              });
              return yield* encodeRevealed({
                secret: Redacted.value(revealed.secret),
                record: new SecretRecord({ ...revealed.record, name }),
              });
            }),
          ),
        ),
      rollDestinationSecret: (environmentId: unknown, input: unknown) =>
        published(
          refuseIfPurged(
            Effect.gen(function* () {
              const id = yield* ownId(
                yield* decodeEnvironmentId(environmentId),
              );
              const roll = yield* decodeRollDestination(input);
              const { name, key } = yield* destinationInRouting(
                roll.destination,
              );
              const rolled = yield* secrets.rollDestination({
                environmentId: id,
                name: key,
                keepPreviousSeconds: roll.keepPreviousSeconds,
                setBy: roll.setBy,
              });
              return yield* encodeRevealed({
                secret: Redacted.value(rolled.secret),
                record: new SecretRecord({ ...rolled.record, name }),
              });
            }),
          ),
        ),
      listSecrets: () =>
        refuseIfPurged(
          visibleSecrets.pipe(Effect.flatMap(encodeSecretSummaries)),
        ),
      // Not published: it changes no secret and writes nothing to the
      // change log. A paused environment is resealed as any other.
      resealSecrets: (environmentId: unknown) =>
        refuseIfPurged(
          Effect.gen(function* () {
            const id = yield* ownId(yield* decodeEnvironmentId(environmentId));
            const ofSecrets = yield* secrets.reseal(id);
            // The alert webhook is under the same keys.
            const ofAlerts = yield* alerts.reseal(id);
            return yield* encodeResealed({
              resealed: ofSecrets.resealed + ofAlerts.resealed,
              unreadable: ofSecrets.unreadable + ofAlerts.unreadable,
            });
          }),
        ),
      // Alerts' settings write nothing to the change log: not published.
      alertSettings: () =>
        refuseIfPurged(
          alerts.settings.pipe(Effect.flatMap(encodeAlertSettings)),
        ),
      setMailAlerts: (on: unknown) =>
        refuseIfPurged(
          decodeOn(on).pipe(
            Effect.flatMap(alerts.setMail),
            Effect.flatMap(encodeAlertSettings),
          ),
        ),
      setAlertWebhook: (environmentId: unknown, input: unknown) =>
        refuseIfPurged(
          Effect.gen(function* () {
            const id = yield* ownId(yield* decodeEnvironmentId(environmentId));
            const setting = yield* decodeSetAlertWebhook(input);
            const settings = yield* alerts.setWebhook({
              environmentId: id,
              url: Redacted.make(setting.url),
              setBy: setting.setBy,
            });
            return yield* encodeAlertSettings(settings);
          }),
        ),
      removeAlertWebhook: () =>
        refuseIfPurged(
          alerts.removeWebhook.pipe(Effect.flatMap(encodeAlertSettings)),
        ),
      testAlert: (environmentId: unknown) =>
        refuseIfPurged(
          Effect.gen(function* () {
            const id = yield* ownId(yield* decodeEnvironmentId(environmentId));
            return yield* encodeAlertChannels(yield* alerts.test(id));
          }),
        ),
      // The one answer with the webhook's address: for the alerter.
      alertWebhook: (environmentId: unknown) =>
        refuseIfPurged(
          Effect.gen(function* () {
            const id = yield* ownId(yield* decodeEnvironmentId(environmentId));
            const url = yield* alerts.webhookUrl(id);
            return yield* encodeAlertWebhook(
              Option.match(url, {
                onNone: () => null,
                onSome: (value) => ({ url: Redacted.value(value) }),
              }),
            );
          }),
        ),
      secretsKeys: () =>
        refuseIfPurged(
          SecretsKeys.describe(secretsKeys).pipe(
            Effect.provide(SecretsCrypto),
            Effect.flatMap(encodeSecretsKeys),
          ),
        ),
      // Routing, the secrets and the verdicts, read in one call so they
      // agree: three contexts, joined here and described by the API.
      sources: () =>
        refuseIfPurged(
          Effect.gen(function* () {
            const { definition } = yield* routing.current;
            const schemes = new Map<string, Scheme>();
            for (const source of definition.sourceNames) {
              const scheme = yield* schemeInForce(definition, source);
              if (scheme !== undefined) {
                schemes.set(source, scheme);
              }
            }
            return yield* encodeSources(
              Sources.overviewOf({
                definition,
                schemes,
                secrets: yield* visibleSecrets,
                verdicts: yield* activity.verdicts(
                  Sources.namedSources(definition),
                ),
              }),
            );
          }),
        ),
    };

    // Ordinary calls do not carry a review and cannot be stale. Decode the
    // explicit version before any reviewed call reaches its use case.
    const ordinary =
      <A extends readonly unknown[], B, E>(
        run: (
          version: number | undefined,
          ...args: A
        ) => Effect.Effect<B, E | RoutingAhead>,
      ) =>
      (...args: A) =>
        run(undefined, ...args).pipe(
          Effect.catchTag("RoutingAhead", Effect.die),
        );
    const reviewed =
      <A extends readonly unknown[], B, E>(
        run: (version: number | undefined, ...args: A) => Effect.Effect<B, E>,
      ) =>
      (value: unknown, ...args: A) =>
        decode(Schema.Int)(value).pipe(
          Effect.flatMap((version) => run(version, ...args)),
        );
    return {
      ...handlers,
      publish: ordinary(handlers.publish),
      replayDelivery: ordinary(handlers.replayDelivery),
      testEvent: ordinary(handlers.testEvent),
      subscribe: ordinary(handlers.subscribe),
      connectDestination: ordinary(handlers.connectDestination),
      reviewedPublish: reviewed(handlers.publish),
      reviewedReplay: reviewed(handlers.replayDelivery),
      reviewedTestEvent: reviewed(handlers.testEvent),
      reviewedSubscribe: reviewed(handlers.subscribe),
      reviewedConnect: reviewed(handlers.connectDestination),
    };
  });
