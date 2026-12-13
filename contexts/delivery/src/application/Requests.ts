/**
 * The use cases for requests: receive one, list them, read one back.
 *
 * This is the only way into the delivery context for requests. Entry points
 * (the environment object, and later a local host) call it and translate its
 * typed errors into their own protocol.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Delivery, DeliveryTarget } from "../domain/Delivery.ts";
import { noDeliveries } from "../domain/DeliveryCounts.ts";
import {
  DeliveryCreated,
  type DeliveryEvent,
  RequestReceived,
} from "../domain/DeliveryEvent.ts";
import * as DeliveryId from "../domain/DeliveryId.ts";
import * as EventType from "../domain/EventType.ts";
import type { FieldValues } from "../domain/FieldPath.ts";
import { HttpMethod } from "../domain/HttpMethod.ts";
import {
  Headers,
  maxBodyBytes,
  ReceivedRequest,
  ReceivedRequestSummary,
} from "../domain/ReceivedRequest.ts";
import * as RequestId from "../domain/RequestId.ts";
import * as SearchQuery from "../domain/SearchQuery.ts";
import type { SearchTerms } from "../domain/SearchQuery.ts";
import { isHeld, Verification } from "../domain/Verification.ts";
import { AllowanceReached } from "./AllowanceReached.ts";
import * as Announce from "./Announce.ts";
import { DeliveryRepository } from "./DeliveryRepository.ts";
import { EnvironmentPaused } from "./EnvironmentPaused.ts";
import { HeldNotKept } from "./HeldNotKept.ts";
import { LimitsRepository } from "./LimitsRepository.ts";
import { PauseRepository } from "./PauseRepository.ts";
import { wakeFor } from "./Pruning.ts";
import { RequestNotFound } from "./RequestNotFound.ts";
import {
  type ListRequestsQuery,
  RequestListItem,
  type RequestPage,
} from "./RequestPage.ts";
import {
  RequestRepository,
  type PublicationClaim,
} from "./RequestRepository.ts";
import { RetentionPolicy } from "./RetentionPolicy.ts";
import { RetentionWakeup } from "./RetentionWakeup.ts";

/** One incoming webhook, as an entry point read it off the wire. */
export const IncomingRequest = Schema.Struct({
  environmentId: EnvironmentId,
  method: HttpMethod,
  path: Schema.String,
  query: Schema.String,
  headers: Headers,
  /** Not yet checked against the size limit: `receive` does that. */
  body: Schema.Uint8Array,
});
export type IncomingRequest = typeof IncomingRequest.Type;

/** An incoming webhook, with where routing says it goes. */
export const ReceiveRequestInput = Schema.Struct({
  ...IncomingRequest.fields,
  publishKey: Schema.optionalKey(Schema.String),
  prior: Schema.optionalKey(
    Schema.Struct({ key: Schema.String, parent: RequestId.RequestId }),
  ),
  /**
   * The source the path names, or `null` when it names none. Like the
   * targets, it is the caller's reading of the request: this context keeps
   * it and never works it out.
   */
  source: Schema.NullOr(Schema.String),
  /**
   * One delivery is created for each target. The delivery context does not
   * decide where a webhook goes: its caller does. A held request is given
   * none, whatever this says.
   */
  targets: Schema.Array(DeliveryTarget),
  /**
   * The verdict on who sent it, or `null` when its source does not verify.
   * Like the source, the caller's reading: this context keeps it, and acts
   * on it only to hold back a request that failed under `enforce`.
   */
  verification: Schema.NullOr(Verification),
  /** Whether it is a test event, sent by Durablehooks rather than a sender. */
  test: Schema.Boolean,
  /**
   * When it was received, if the caller read the moment to check a
   * signature against it, so the request is stored with the moment its
   * verdict was reached at. Absent: now.
   */
  receivedAt: Schema.optionalKey(Schema.DateTimeUtc),
});
export type ReceiveRequestInput = typeof ReceiveRequestInput.Type;

/**
 * What was recorded for one incoming webhook. The request's summary says
 * its verdict, and `held` whether it was held back, so the entry point can
 * answer the sender.
 */
export class Received extends Schema.Class<Received>(
  "@durablehooks/delivery/Received",
)({
  request: ReceivedRequestSummary,
  sharedConflict: Schema.optionalKey(Schema.Boolean),
  duplicate: Schema.optionalKey(Schema.Literals(["same", "conflict"])),
  /**
   * The deliveries created for it, one per target, in the targets' order.
   * None for a held request.
   */
  deliveries: Schema.Array(DeliveryId.DeliveryId),
}) {
  /** Failed verification under `enforce`: stored, and given no delivery. */
  get held(): boolean {
    return this.request.held;
  }
}

/** The body is larger than a request may carry. Nothing was stored. */
export class PayloadTooLarge extends Schema.TaggedError<PayloadTooLarge>()(
  "PayloadTooLarge",
  {
    size: Schema.Int,
    limit: Schema.Int,
  },
) {}

const duplicate = (
  previous: {
    readonly request: ReceivedRequest;
    readonly deliveries: ReadonlyArray<DeliveryId.DeliveryId>;
  },
  input: Uint8Array,
) => {
  const same = previous.request.hasBody(input);
  return new Received({
    request: previous.request.summary,
    deliveries: previous.deliveries,
    ...(previous.request.headers["x-durablehooks-shared-conflict"] === "1"
      ? { sharedConflict: true }
      : {}),
    duplicate: same ? "same" : "conflict",
  });
};

type IntakeError =
  | PayloadTooLarge
  | EnvironmentPaused
  | AllowanceReached
  | HeldNotKept
  | PersistenceError;

export class Requests extends Context.Service<
  Requests,
  {
    readonly publication: (
      key: string,
      body: Uint8Array,
      prior?: ReceiveRequestInput["prior"],
    ) => Effect.Effect<Received | undefined, PersistenceError>;
    /**
     * Stores an incoming webhook with a delivery for each of its targets,
     * then hands the dispatcher's deliveries to the dispatch queue, and
     * nudges the machine listening if any delivery is a machine's to send.
     *
     * It is stored with its verdict. A held one (failed under `enforce`)
     * is stored and given no delivery, whatever its targets: nothing is
     * delivered round a failed check.
     *
     * A paused environment (`PauseRepository`) refuses it with
     * `EnvironmentPaused`, and stores nothing. So do the limits the
     * environment was last told (`LimitsRepository`, docs/billing.md):
     * while its intake is refused, a sender's webhook is refused with
     * `AllowanceReached`; while held webhooks are not kept, one whose
     * verdict would hold it is refused with `HeldNotKept`. Neither stores
     * or counts anything, and neither refuses a test event.
     *
     * It succeeds once the webhook is stored. If the queue then refuses the
     * deliveries, they stay `pending`: the webhook is safe, it has not been
     * sent on yet, and the sweep (`Sweep`) queues them again. A nudge that
     * goes nowhere is the same: the delivery waits, and the sweep nudges.
     */
    readonly receive: (
      input: ReceiveRequestInput,
    ) => Effect.Effect<Received, IntakeError>;
    /** A lost claim may read a receipt but cannot create one. */
    readonly receiveClaimed: (
      input: ReceiveRequestInput,
      claim: PublicationClaim,
    ) => Effect.Effect<Received | undefined, IntakeError>;

    /**
     * Whether a webhook would be taken now: `EnvironmentPaused` while the
     * environment is paused, and for a sender's (not a test event,
     * `test`) `AllowanceReached` while its intake is refused, as `receive`
     * would refuse it. For a caller with work to do before `receive`
     * (checking a signature, which decrypts the source's secrets), so a
     * refused webhook is refused first and does none of it. `receive`
     * still checks for itself.
     */
    readonly accepting: (input: {
      readonly test: boolean;
    }) => Effect.Effect<
      void,
      EnvironmentPaused | AllowanceReached | PersistenceError
    >;

    /**
     * One page of requests, newest first. With a search, of the requests
     * it matches, searching no more than its bounds allow in one call
     * (`SearchQuery.ts`): the page may be short, or empty, with more to
     * search from `next`, and says how far it searched.
     */
    readonly list: (
      query: ListRequestsQuery,
    ) => Effect.Effect<RequestPage, PersistenceError>;

    /** One request with its headers and body. */
    readonly get: (
      id: RequestId.RequestId,
    ) => Effect.Effect<ReceivedRequest, RequestNotFound | PersistenceError>;
  }
>()("@durablehooks/delivery/application/Requests") {
  static readonly layer = Layer.effect(
    Requests,
    Effect.gen(function* () {
      const repository = yield* RequestRepository;
      const deliveryRepository = yield* DeliveryRepository;
      const pauses = yield* PauseRepository;
      const limits = yield* LimitsRepository;
      const announce = yield* Announce.make;
      const retention = yield* RetentionPolicy;
      const retentionWakeup = yield* RetentionWakeup;
      const random = yield* SecureRandom.SecureRandom;
      const withRandom = Effect.provideService(
        SecureRandom.SecureRandom,
        random,
      );

      const accepting = Effect.fn("Requests.accepting")(function* (input: {
        readonly test: boolean;
      }) {
        if (Option.isSome(yield* pauses.pausedSince)) {
          return yield* new EnvironmentPaused({});
        }
        // A test event is ours, and counted on nothing: never refused.
        if (input.test) {
          return;
        }
        const { intake } = yield* limits.current;
        const until = intake.refusedUntil(yield* DateTime.now);
        if (until !== null) {
          return yield* new AllowanceReached({
            until: DateTime.toEpochMillis(until),
          });
        }
      });

      const receive = Effect.fn("Requests.receive")(function* (
        input: ReceiveRequestInput,
        claim?: PublicationClaim,
      ) {
        yield* accepting({ test: input.test });
        const size = input.body.byteLength;
        if (size > maxBodyBytes) {
          return yield* new PayloadTooLarge({ size, limit: maxBodyBytes });
        }

        const {
          targets,
          publishKey,
          prior,
          receivedAt: given,
          ...received
        } = input;
        const receivedAt = given ?? (yield* DateTime.now);
        const request = new ReceivedRequest({
          ...received,
          id: yield* withRandom(RequestId.generate),
          receivedAt,
          // Read once, here, where every request is made: a sender's, a
          // test event's, and so a held one released later too.
          eventType: EventType.read(received.headers, received.body),
        });
        const held = isHeld(request.verification);
        // Held while held webhooks are not kept: answered as held, and
        // nothing stored or counted. Never a test event.
        if (
          held &&
          !request.test &&
          (yield* limits.current).intake.dropsHeld(receivedAt)
        ) {
          return yield* new HeldNotKept({});
        }
        // Held: stored, and sent nowhere, whatever the caller routed it to.
        const owed = held ? [] : targets;
        const deliveries = yield* Effect.forEach(owed, (target) =>
          Effect.map(withRandom(DeliveryId.generate), (id) =>
            Delivery.create({
              id,
              environmentId: request.environmentId,
              requestId: request.id,
              source: request.source,
              target,
              at: receivedAt,
            }),
          ),
        );
        yield* Effect.annotateCurrentSpan({
          "durablehooks.environment.id": request.environmentId,
          "durablehooks.request.id": request.id,
          "durablehooks.request.body_size": size,
          "durablehooks.request.verification":
            request.verification?.status ?? "none",
          "durablehooks.request.held": request.held,
        });

        const events: ReadonlyArray<DeliveryEvent> = [
          RequestReceived.of(request),
          ...deliveries.map((delivery) => DeliveryCreated.of(delivery)),
        ];
        const stored = yield* repository.add(
          request,
          deliveries,
          events,
          publishKey,
          prior,
          claim,
        );
        if (stored === "lost") return undefined;
        if ("request" in stored) {
          return duplicate(stored, request.body);
        }
        const { inserted } = stored;
        yield* Effect.annotateCurrentSpan(
          "durablehooks.request.deliveries",
          inserted.length,
        );

        // The webhook is stored: from here on the sender must get a
        // success, so nothing that tells the senders may fail it.
        yield* announce(inserted);
        // It ages out one day, and pruning is to be woken then. Nearly
        // always it already is, for an older request, and this touches
        // nothing. A wake-up that could not be asked for fails nothing:
        // the webhook is stored, and an instance that starts asks again.
        yield* wakeFor(retention, retentionWakeup, request).pipe(
          Effect.catchCause((cause) =>
            Effect.logError("retention's wake-up not asked for", cause),
          ),
        );

        return new Received({
          request: request.summary,
          ...(stored.sharedConflict ? { sharedConflict: true } : {}),
          deliveries: inserted.map((delivery) => delivery.id),
        });
      });

      /** The list's own filters, as the repository is asked them. */
      const narrowedBy = (query: ListRequestsQuery) => ({
        // Identifiers sort by time, so "since" is a bound on them; and
        // on when each was received, which is what it means.
        notBefore: query.since ? RequestId.floor(query.since) : undefined,
        receivedSince: query.since,
        source: query.source,
        origin: query.origin,
        deliveries: query.deliveries,
        verification: query.verification,
      });

      /** A page's rows as a list shows them: counts, and the columns asked for. */
      const itemsOf = Effect.fnUntraced(function* (
        query: ListRequestsQuery,
        page: ReadonlyArray<ReceivedRequestSummary>,
      ) {
        const ids = page.map((request) => request.id);
        const counts = yield* deliveryRepository.countsByRequest(ids);
        // The columns asked for, read from the bodies of this page's rows
        // only, never the one read past it.
        const paths = query.fields ?? [];
        const values =
          paths.length === 0 || ids.length === 0
            ? new Map<RequestId.RequestId, FieldValues>()
            : yield* repository.fields(ids, paths);
        return page.map((request) => {
          const summary = counts.get(request.id);
          return new RequestListItem({
            ...request,
            deliveries: summary?.counts ?? noDeliveries,
            ...(summary?.singleDelivery && {
              singleDelivery: summary.singleDelivery,
            }),
            fields:
              paths.length === 0
                ? {}
                : (values.get(request.id) ??
                  Object.fromEntries(paths.map((path) => [path, null]))),
          });
        });
      });

      /**
       * A page of a search: the list's rows read newest first a chunk at a
       * time, each chunk searched where it is stored, until a page and one
       * more have matched, the rows run out, or the call's bounds are
       * reached (`SearchQuery.ts`: so many rows, so many bytes of body).
       * Every call searches one row at least, so going on from `next`
       * always moves.
       */
      const search = Effect.fn("Requests.search")(function* (
        query: ListRequestsQuery,
        terms: SearchTerms,
      ) {
        const matched: Array<{
          readonly request: ReceivedRequestSummary;
          readonly at: number;
        }> = [];
        let scanned = 0;
        let bytes = 0;
        let before = query.before;
        let ended = false;
        let bounded = false;
        while (matched.length <= query.limit && !ended && !bounded) {
          const want = Math.min(
            SearchQuery.chunkRows,
            SearchQuery.scanRows - scanned,
          );
          const rows = yield* repository.list({
            ...narrowedBy(query),
            limit: want,
            before,
          });
          const taken: Array<ReceivedRequestSummary> = [];
          for (const row of rows) {
            const cost = Math.min(row.bodySize, SearchQuery.bodyBytes);
            if (
              scanned + taken.length > 0 &&
              bytes + cost > SearchQuery.scanBytes
            ) {
              bounded = true;
              break;
            }
            bytes += cost;
            taken.push(row);
          }
          ended = !bounded && rows.length < want;
          const found = yield* repository.matching(
            taken.map((row) => row.id),
            terms,
          );
          for (const row of taken) {
            scanned += 1;
            if (found.has(row.id)) {
              matched.push({ request: row, at: scanned });
            }
          }
          before = taken.at(-1)?.id ?? before;
          if (!ended && scanned >= SearchQuery.scanRows) {
            bounded = true;
          }
        }
        yield* Effect.annotateCurrentSpan({
          "durablehooks.search.rows": scanned,
          "durablehooks.search.bytes": bytes,
        });
        const page = matched.slice(0, query.limit);
        const items = yield* itemsOf(
          query,
          page.map(({ request }) => request),
        );
        const last = page.at(-1);
        if (matched.length > query.limit && last !== undefined) {
          // A page and more matched: the next goes on from its last.
          return {
            items,
            next: last.request.id,
            searched: { rows: last.at, until: last.request.id },
          };
        }
        const until = ended ? null : (before ?? null);
        return { items, next: until, searched: { rows: scanned, until } };
      });

      const list = Effect.fn("Requests.list")(function* (
        query: ListRequestsQuery,
      ) {
        if (query.search !== undefined) {
          return yield* search(query, query.search);
        }
        // One more than asked for says whether another page exists, without
        // a second query.
        const rows = yield* repository.list({
          ...narrowedBy(query),
          limit: query.limit + 1,
          before: query.before,
        });
        const items = yield* itemsOf(query, rows.slice(0, query.limit));
        const last = items.at(-1);
        return {
          items,
          next: rows.length > query.limit && last ? last.id : null,
        };
      });

      const get = Effect.fn("Requests.get")(function* (
        id: RequestId.RequestId,
      ) {
        yield* Effect.annotateCurrentSpan({ "durablehooks.request.id": id });
        const found = yield* repository.findById(id);
        if (Option.isNone(found)) {
          return yield* new RequestNotFound({ id });
        }
        return found.value;
      });

      return Requests.of({
        publication: (key, body, prior) =>
          repository
            .publication(key, prior)
            .pipe(Effect.map((prior) => prior && duplicate(prior, body))),
        receiveClaimed: receive,
        receive: (input) =>
          receive(input).pipe(
            Effect.map(Option.fromNullishOr),
            Effect.map(Option.getOrThrow),
          ),
        accepting,
        list,
        get,
      });
    }),
  );
}
