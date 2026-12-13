/**
 * How another Worker talks to one environment: the object's calls, with
 * arguments encoded and results decoded back into domain values.
 *
 * It is the one way to reach an environment's object, because it is the one
 * place that looks the object up in the EU jurisdiction (`Jurisdiction.ts`).
 *
 * A secret goes to the object as text and comes back as text (see
 * `EnvironmentRpc.ts`); here it is `Redacted` on both sides of that, so a
 * caller never holds one that prints.
 *
 * **Example** (Calling an environment from a Worker)
 *
 * ```ts
 * const environments = yield* Environment.from(EnvironmentHost)
 * // ...inside `fetch`:
 * const environment = EnvironmentClient.make(environments, environmentId)
 * const page = yield* environment.listRequests({ limit: 50 })
 * ```
 */
import type { CountDeliveriesQuery } from "@durablehooks/delivery/application/DeliveryCount";
import type { ListIssuesQuery } from "@durablehooks/delivery/application/IssuePage";
import type { ListDeliveriesQuery } from "@durablehooks/delivery/application/DeliveryPage";
import type { RecordAttemptInput } from "@durablehooks/delivery/application/RecordAttemptInput";
import type { ReplayDeliveriesQuery } from "@durablehooks/delivery/application/ReplayedBatch";
import type {
  DeliveryReplayExpectation,
  RequestExpectation,
} from "@durablehooks/delivery/application/ReplayConditions";
import type { IncomingRequest } from "@durablehooks/delivery/application/Requests";
import type { ListRequestsQuery } from "@durablehooks/delivery/application/RequestPage";
import type { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import type { IssueId } from "@durablehooks/delivery/domain/IssueId";
import type { RequestId } from "@durablehooks/delivery/domain/RequestId";
import type { Window } from "@durablehooks/delivery/domain/Stats";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import type { SettledHour } from "@durablehooks/usage/domain/SettledHour";
import type { SigningSecret } from "@durablehooks/signatures/domain/SigningSecret";
import { Effect, Option, Predicate, Redacted, Schema } from "effect";
import type {
  HttpServerError,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import type { CheckAgainQuery } from "@durablehooks/delivery/application/CheckedAgain";
import type { Fault } from "@durablehooks/signatures/domain/Fault";
import type { Headers } from "@durablehooks/delivery/domain/ReceivedRequest";
import {
  AlertChannelsWire,
  AlertSettingsWire,
  AlertWebhookWire,
  ActivityWire,
  AppliedRoutingWire,
  ConnectWire,
  AttemptDetailWire,
  CheckAgainQueryWire,
  CheckedAgainBatchWire,
  CheckedAgainWire,
  TestEventWire,
  CountQueryWire,
  DeliveriesQueryWire,
  DeliveriesWire,
  DeliveryReplayExpectationWire,
  DeliveryReplayPlanWire,
  ReplayPlanWire,
  RequestExpectationWire,
  DeliveryCountWire,
  DeliveryDetailsWire,
  DeliveryDetailWire,
  DeliveryPageWire,
  DeliveryWire,
  DispatchJobWire,
  type EnvironmentRpc,
  IssuePageWire,
  IssuesQueryWire,
  IssueWire,
  PausedSinceWire,
  PresenceWire,
  ReceivedWire,
  RecordAttemptWire,
  MeterHoursWire,
  ResealedWire,
  SecretsKeysWire,
  ReplayedBatchWire,
  ReplayQueryWire,
  RequestPageWire,
  RequestsQueryWire,
  RequestWire,
  RevealedSecretWire,
  RoutingDefinitionWire,
  SecretSummariesWire,
  SecretSummaryWire,
  SettledHoursWire,
  SinceWire,
  SourcesWire,
  TimelineWire,
  UsageReportsWire,
} from "./EnvironmentRpc.ts";
import * as Jurisdiction from "./Jurisdiction.ts";
import { type Terms, TermsWire } from "./Terms.ts";

// Both sides encode and decode with the same Schemas, from the same build.
// If a value does not decode or encode, the two sides disagree: a defect.
const decode = <S extends Schema.Top>(schema: S) => {
  const decodeUnknown = Schema.decodeUnknownEffect(schema);
  return (wire: unknown) => Effect.orDie(decodeUnknown(wire));
};
const encode = <S extends Schema.Top>(schema: S) => {
  const encodeValue = Schema.encodeEffect(schema);
  return (value: S["Type"]) => Effect.orDie(encodeValue(value));
};

const decodeReceived = decode(ReceivedWire);
const decodeRequest = decode(RequestWire);
const decodeRequestPage = decode(RequestPageWire);
const decodeDelivery = decode(DeliveryWire);
const decodeDeliveryPage = decode(DeliveryPageWire);
const decodeDeliveryCount = decode(DeliveryCountWire);
const decodeDeliveryDetail = decode(DeliveryDetailWire);
const decodeDeliveryDetails = decode(DeliveryDetailsWire);
const decodeActivity = decode(ActivityWire);
const decodeIssue = decode(IssueWire);
const decodeIssuePage = decode(IssuePageWire);
const encodeIssuesQuery = encode(IssuesQueryWire);
const encodeRequestsQuery = encode(RequestsQueryWire);
const encodeDeliveriesQuery = encode(DeliveriesQueryWire);
const encodeCountQuery = encode(CountQueryWire);
const decodeJob = decode(DispatchJobWire);
const decodeRouting = decode(AppliedRoutingWire);
const encodeAttempt = encode(RecordAttemptWire);
const encodeDefinition = encode(RoutingDefinitionWire);
const encodeConnect = encode(ConnectWire);
const decodePresence = decode(PresenceWire);
const decodeSince = decode(SinceWire);
const decodePausedSince = decode(PausedSinceWire);
const encodeReplayQuery = encode(ReplayQueryWire);
const decodeReplayed = decode(ReplayedBatchWire);
const decodeDeliveries = decode(DeliveriesWire);
const decodeReplayPlan = decode(ReplayPlanWire);
const decodeDeliveryReplayPlan = decode(DeliveryReplayPlanWire);
const encodeDeliveryExpectation = encode(DeliveryReplayExpectationWire);
const encodeRequestExpectation = encode(RequestExpectationWire);
const encodeSettledHours = encode(SettledHoursWire);
const encodeTerms = encode(TermsWire);
const decodeMeterHours = decode(MeterHoursWire);
const decodeUsageReports = decode(UsageReportsWire);
const decodeSecretSummary = decode(SecretSummaryWire);
const decodeSecretSummaries = decode(SecretSummariesWire);
const decodeRevealedWire = decode(RevealedSecretWire);
const decodeSources = decode(SourcesWire);
const decodeResealed = decode(ResealedWire);
const decodeSecretsKeys = decode(SecretsKeysWire);
const decodeCheckedAgain = decode(CheckedAgainWire);
const decodeCheckedAgainBatch = decode(CheckedAgainBatchWire);
const encodeCheckAgainQuery = encode(CheckAgainQueryWire);
const encodeTestEvent = encode(TestEventWire);
const decodeTimeline = decode(TimelineWire);
const decodeAttemptDetail = decode(AttemptDetailWire);

const decodeAlertSettings = decode(AlertSettingsWire);
const decodeAlertWebhook = decode(AlertWebhookWire);
const decodeAlertChannels = decode(AlertChannelsWire);

/** A destination's secret as the object answered it, made `Redacted`. */
const decodeRevealed = (wire: unknown) =>
  Effect.map(decodeRevealedWire(wire), ({ secret, record }) => ({
    secret: Redacted.make(secret),
    record,
  }));

/**
 * The call never got an answer from the environment object: the object could
 * not be started or reached. Whether it did the work is unknown.
 */
export class EnvironmentUnreachable extends Schema.TaggedError<EnvironmentUnreachable>()(
  "EnvironmentUnreachable",
  {
    environmentId: Schema.String,
    cause: Schema.Defect(),
  },
) {}

/**
 * The stub Alchemy gives for an object: its typed calls, and `fetch`, which
 * passes a request to the object's own `fetch` handler.
 */
export interface EnvironmentStub extends EnvironmentRpc {
  readonly fetch: (
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    HttpServerError.HttpServerError,
    never
  >;
}

/**
 * The namespace a Worker gets from `yield* Environment.from(EnvironmentHost)`.
 * Only its jurisdiction is used: the unrestricted namespace gives the same
 * name a different object, one that holds none of the environment's data.
 */
export interface EnvironmentNamespace<Stub extends EnvironmentStub> {
  readonly jurisdiction: (jurisdiction: typeof Jurisdiction.jurisdiction) => {
    readonly getByName: (name: string) => Stub;
  };
}

export const make = <Stub extends EnvironmentStub>(
  namespace: EnvironmentNamespace<Stub>,
  environmentId: EnvironmentId,
) => {
  // The object's name is the environment's identifier, so the same
  // environment always reaches the same instance. This is the only lookup:
  // every object lives in the EU jurisdiction, and a lookup outside it
  // would reach another object of the same name.
  const stub = namespace
    .jurisdiction(Jurisdiction.jurisdiction)
    .getByName(environmentId);

  // A call that fails in transit fails with Alchemy's `RpcCallError`, which
  // the object's declared errors do not mention. Name it here, so callers
  // see it in the type and have to decide what it means for them.
  const reachable = <A, E, R>(
    call: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | EnvironmentUnreachable, R> =>
    Effect.mapError(call, (error) =>
      Predicate.isTagged(error, "RpcCallError")
        ? new EnvironmentUnreachable({ environmentId, cause: error })
        : error,
    );

  return {
    receive: (input: IncomingRequest) =>
      reachable(stub.receive(input)).pipe(Effect.flatMap(decodeReceived)),

    /** `by` is who asked, as `SetBy.ts` labels a caller. */
    verifyRequest: (id: RequestId, by?: string) =>
      reachable(stub.verifyRequest(environmentId, id, by ?? null)).pipe(
        Effect.flatMap(decodeCheckedAgain),
      ),

    verifyRequests: (query: CheckAgainQuery, by?: string) =>
      encodeCheckAgainQuery(query).pipe(
        Effect.flatMap((wire) =>
          reachable(stub.verifyRequests(environmentId, wire, by ?? null)),
        ),
        Effect.flatMap(decodeCheckedAgainBatch),
      ),

    testEvent: (input: {
      readonly source: string;
      readonly headers: Headers;
      readonly body: Uint8Array;
      readonly fault: Fault | null;
    }) =>
      encodeTestEvent(input).pipe(
        Effect.flatMap((wire) =>
          reachable(stub.testEvent(environmentId, wire)),
        ),
        Effect.flatMap(decodeReceived),
      ),

    listRequests: (query: ListRequestsQuery) =>
      encodeRequestsQuery(query).pipe(
        Effect.flatMap((wire) => reachable(stub.listRequests(wire))),
        Effect.flatMap(decodeRequestPage),
      ),

    requestDeliveries: (id: RequestId) =>
      reachable(stub.requestDeliveries(id)).pipe(
        Effect.flatMap(decodeDeliveryDetails),
      ),

    activity: (window: Window) =>
      reachable(stub.activity(window)).pipe(Effect.flatMap(decodeActivity)),

    getRequest: (id: RequestId) =>
      reachable(stub.getRequest(id)).pipe(Effect.flatMap(decodeRequest)),

    listDeliveries: (query: ListDeliveriesQuery) =>
      encodeDeliveriesQuery(query).pipe(
        Effect.flatMap((wire) => reachable(stub.listDeliveries(wire))),
        Effect.flatMap(decodeDeliveryPage),
      ),

    countDeliveries: (query: CountDeliveriesQuery) =>
      encodeCountQuery(query).pipe(
        Effect.flatMap((wire) => reachable(stub.countDeliveries(wire))),
        Effect.flatMap(decodeDeliveryCount),
      ),

    getDelivery: (id: DeliveryId) =>
      reachable(stub.getDelivery(id)).pipe(
        Effect.flatMap(decodeDeliveryDetail),
      ),

    /** A request's timeline: its stages, and a lane per delivery. */
    requestTimeline: (id: RequestId) =>
      reachable(stub.requestTimeline(id)).pipe(Effect.flatMap(decodeTimeline)),

    /** One attempt of a delivery, whole. */
    attempt: (deliveryId: DeliveryId, attemptId: AttemptId) =>
      reachable(stub.attempt(deliveryId, attemptId)).pipe(
        Effect.flatMap(decodeAttemptDetail),
      ),

    /** `None` when the delivery is not pending: there is nothing to send. */
    claimDelivery: (id: DeliveryId) =>
      reachable(stub.claimDelivery(id, true)).pipe(
        Effect.flatMap((wire) =>
          wire === null
            ? Effect.succeed(Option.none())
            : Effect.map(decodeJob(wire), Option.some),
        ),
      ),

    recordAttempt: (input: RecordAttemptInput) =>
      encodeAttempt(input).pipe(
        Effect.flatMap((wire) => reachable(stub.recordAttempt(wire))),
        Effect.flatMap(decodeDelivery),
      ),

    listIssues: (query: ListIssuesQuery) =>
      encodeIssuesQuery(query).pipe(
        Effect.flatMap((wire) => reachable(stub.listIssues(wire))),
        Effect.flatMap(decodeIssuePage),
      ),

    getIssue: (id: IssueId) =>
      reachable(stub.getIssue(id)).pipe(Effect.flatMap(decodeIssue)),

    /** `by` is who asked, as `SetBy.ts` labels a caller. */
    acknowledgeIssue: (id: IssueId, by: string) =>
      reachable(stub.acknowledgeIssue(id, by)).pipe(
        Effect.flatMap(decodeIssue),
      ),

    /** `by` is who asked, as `SetBy.ts` labels a caller. */
    resolveIssue: (id: IssueId, by: string) =>
      reachable(stub.resolveIssue(id, by)).pipe(Effect.flatMap(decodeIssue)),

    /**
     * `by` is who asked, as `SetBy.ts` labels a caller. With `expect`,
     * only if the delivery is still as the caller showed it, by a call of
     * its own that an object from before it does not have: there it fails,
     * sending nothing, instead of replaying what was not confirmed.
     */
    replayDelivery: (
      id: DeliveryId,
      by?: string,
      expect?: DeliveryReplayExpectation,
    ) =>
      (expect === undefined
        ? reachable(stub.replayDelivery(id, by ?? null))
        : encodeDeliveryExpectation(expect).pipe(
            Effect.flatMap((wire) =>
              reachable(stub.replayDeliveryAsShown(id, by ?? null, wire)),
            ),
          )
      ).pipe(Effect.flatMap(decodeDelivery)),

    /** What replaying a delivery would do now. */
    deliveryReplayPlan: (id: DeliveryId) =>
      reachable(stub.deliveryReplayPlan(id)).pipe(
        Effect.flatMap(decodeDeliveryReplayPlan),
      ),

    /** `by` is who asked, as `SetBy.ts` labels a caller. */
    cancelDelivery: (id: DeliveryId, by?: string) =>
      reachable(stub.cancelDelivery(id, by ?? null)).pipe(
        Effect.flatMap(decodeDelivery),
      ),

    replayDeliveries: (query: ReplayDeliveriesQuery, by?: string) =>
      encodeReplayQuery(query).pipe(
        Effect.flatMap((wire) =>
          reachable(stub.replayDeliveries(wire, by ?? null)),
        ),
        Effect.flatMap(decodeReplayed),
      ),

    /**
     * To `destination` only, or with `null` to every one routing gives.
     * With `expect`, only if routing and the deliveries are as the caller
     * showed them (`replayPlan`), by a call of its own, as for a delivery.
     */
    replayRequest: (
      id: RequestId,
      destination: string | null,
      by?: string,
      expect?: RequestExpectation,
    ) =>
      (expect === undefined
        ? reachable(stub.replayRequest(id, destination, by ?? null))
        : encodeRequestExpectation(expect).pipe(
            Effect.flatMap((wire) =>
              reachable(
                stub.replayRequestAsShown(id, destination, by ?? null, wire),
              ),
            ),
          )
      ).pipe(Effect.flatMap(decodeDeliveries)),

    /** What replaying a request would do now, to `destination` only or all. */
    replayPlan: (id: RequestId, destination: string | null = null) =>
      reachable(stub.replayPlan(id, destination)).pipe(
        Effect.flatMap(decodeReplayPlan),
      ),

    /**
     * With `force`, even if it leaves out what was added one at a time,
     * which it then removes.
     */
    applyRouting: (definition: RoutingDefinition, force = false) =>
      encodeDefinition(definition).pipe(
        Effect.flatMap((wire) =>
          reachable(stub.applyRouting(environmentId, wire, force)),
        ),
        Effect.flatMap(decodeRouting),
      ),

    /** Connects a source to a destination; `by` labels who asked. */
    connectDestination: (input: (typeof ConnectWire)["Type"]) =>
      encodeConnect(input).pipe(
        Effect.flatMap((wire) =>
          reachable(stub.connectDestination(environmentId, wire)),
        ),
        Effect.flatMap(decodeRouting),
      ),

    getRouting: () =>
      reachable(stub.getRouting()).pipe(Effect.flatMap(decodeRouting)),

    /**
     * Sets a source's secret; with `keepPreviousSeconds` above 0, rolls
     * it. `setBy` is a short label of who asked.
     */
    setSourceSecret: (input: {
      readonly initial?: boolean;
      readonly reservationVersion?: number;
      readonly source: string;
      readonly secret: SigningSecret;
      readonly keepPreviousSeconds: number;
      readonly setBy: string;
    }) =>
      reachable(
        stub.setSourceSecret(environmentId, {
          ...input,
          secret: Redacted.value(input.secret),
        }),
      ).pipe(Effect.flatMap(decodeSecretSummary)),

    /** Removes a source's secret, and the previous ones beside it. */
    removeSourceSecret: (source: string) =>
      reachable(stub.removeSourceSecret(source)),

    /** A destination's signing secret, made the first time. */
    revealDestinationSecret: (destination: string, setBy: string) =>
      reachable(
        stub.revealDestinationSecret(environmentId, destination, setBy),
      ).pipe(Effect.flatMap(decodeRevealed)),

    /** A new signing secret for a destination; answers it. */
    rollDestinationSecret: (input: {
      readonly destination: string;
      readonly keepPreviousSeconds: number;
      readonly setBy: string;
    }) =>
      reachable(stub.rollDestinationSecret(environmentId, input)).pipe(
        Effect.flatMap(decodeRevealed),
      ),

    /** What secrets are set: never a secret. */
    listSecrets: () =>
      reachable(stub.listSecrets()).pipe(Effect.flatMap(decodeSecretSummaries)),

    /**
     * Re-encrypts the environment's secrets under the key the object now
     * seals with; answers how many were, and how many did not decrypt.
     * Harmless to repeat.
     */
    resealSecrets: () =>
      reachable(stub.resealSecrets(environmentId)).pipe(
        Effect.flatMap(decodeResealed),
      ),

    /** Who the environment's alerts go to: never the webhook's address. */
    alertSettings: () =>
      reachable(stub.alertSettings()).pipe(Effect.flatMap(decodeAlertSettings)),

    /** Mails the workspace's members the alerts, or stops. */
    setMailAlerts: (on: boolean) =>
      reachable(stub.setMailAlerts(on)).pipe(
        Effect.flatMap(decodeAlertSettings),
      ),

    /** Sets the alert webhook; `setBy` is a short label of who asked. */
    setAlertWebhook: (input: {
      readonly url: Redacted.Redacted<string>;
      readonly setBy: string;
    }) =>
      reachable(
        stub.setAlertWebhook(environmentId, {
          url: Redacted.value(input.url),
          setBy: input.setBy,
        }),
      ).pipe(Effect.flatMap(decodeAlertSettings)),

    /** Removes the alert webhook, if one is set. */
    removeAlertWebhook: () =>
      reachable(stub.removeAlertWebhook()).pipe(
        Effect.flatMap(decodeAlertSettings),
      ),

    /** Hands off a test alert; answers by which channels it leaves. */
    testAlert: () =>
      reachable(stub.testAlert(environmentId)).pipe(
        Effect.flatMap(decodeAlertChannels),
      ),

    /**
     * The alert webhook's address, decrypted and made `Redacted`, or
     * `None`: for the alerter alone, at the moment it posts.
     */
    alertWebhook: () =>
      reachable(stub.alertWebhook(environmentId)).pipe(
        Effect.flatMap(decodeAlertWebhook),
        Effect.map((wire) =>
          wire === null
            ? Option.none<Redacted.Redacted<string>>()
            : Option.some(Redacted.make(wire.url)),
        ),
      ),

    /**
     * The secrets keys the object runs with: the sealing version and each
     * bound version's fingerprint, never a key.
     */
    secretsKeys: () =>
      reachable(stub.secretsKeys()).pipe(Effect.flatMap(decodeSecretsKeys)),

    /** Each source, how it verifies, its secret's state and its verdicts. */
    sources: () =>
      reachable(stub.sources()).pipe(Effect.flatMap(decodeSources)),

    /** Who is listening through the relay, or nobody. */
    presence: () =>
      reachable(stub.presence()).pipe(Effect.flatMap(decodePresence)),

    /** Pauses the environment; answers since when it is paused. */
    pause: () => reachable(stub.pause()).pipe(Effect.flatMap(decodeSince)),

    /** Ends a pause, and has what is owed sent. */
    resume: () => reachable(stub.resume()),

    /** Since when the environment is paused, or `None`. */
    pausedSince: () =>
      reachable(stub.pausedSince()).pipe(
        Effect.flatMap(decodePausedSince),
        Effect.map(Option.fromNullishOr),
      ),

    /**
     * The ledger holds these hours at these versions: the object marks
     * them settled, and stops reporting them unless counted again. With
     * `terms`, it keeps them and acts on them from then on; without, what
     * it keeps of terms is left as it is.
     */
    applyTerms: (terms: Terms) =>
      Effect.flatMap(encodeTerms(terms), (wire) =>
        reachable(stub.applyTerms(wire)),
      ),
    settleUsage: (hours: ReadonlyArray<SettledHour>, terms?: Terms) =>
      Effect.gen(function* () {
        const wire = yield* encodeSettledHours(hours);
        if (terms === undefined) {
          return yield* reachable(stub.settleUsage(wire));
        }
        const termsWire = yield* encodeTerms(terms);
        return yield* reachable(stub.settleUsage(wire, termsWire));
      }),

    /** The newest hours of the environment's meter, newest first. */
    usageHours: (limit: number) =>
      reachable(stub.usageHours(limit)).pipe(Effect.flatMap(decodeMeterHours)),

    /**
     * Empties the object for good and leaves it refusing every call.
     * Answers the environment's last usage, as final reports, for the
     * caller to send on. Purging a purged object succeeds, and answers the
     * same reports.
     */
    purge: () =>
      reachable(stub.purge()).pipe(
        // An object still running the code from before purge answered
        // anything answers nothing: a deploy replaces the Workers one
        // after another, and by then its data is gone. It had no meter
        // either, so nothing is no reports, not a failure.
        Effect.flatMap((answer: unknown) => decodeUsageReports(answer ?? [])),
      ),

    /**
     * Passes a relay upgrade to the object and gives back its answer: the
     * 101 that carries the socket, from then on between the caller and the
     * object. The caller has checked access and set the principal header.
     */
    relay: (request: HttpServerRequest.HttpServerRequest) =>
      reachable(stub.fetch(request)),
  };
};

/** One environment, as `make` gives it. */
export type Client = ReturnType<typeof make>;

/**
 * What storing a webhook can fail with, as the contract declares it: for a
 * Worker that answers a sender by it (ingest), which so need not know
 * which context each error comes from.
 */
export type ReceiveError = Effect.Error<ReturnType<Client["receive"]>>;
