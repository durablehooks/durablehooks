/**
 * The use case behind the overview: what an environment received and
 * delivered over the last hour, day or week, read from its counts; and
 * behind the sources' rows, the verdicts on each source's webhooks over
 * the last day (`verdicts`).
 *
 * It reads a bounded number of small rows whatever the environment's
 * traffic, so it is safe to ask for often. Beside the counts, how each
 * destination and source stands now: its deliveries pending and retrying,
 * read among the `retryingReadCap` pending soonest due; of what the
 * window saw fail, what is failed still, read off the failed deliveries
 * whose last failure is in the window, up to `failedReadCap` of them; and
 * each destination's latest attempt, one lookup each
 * (`DeliveryRepository.lastAttemptTo`).
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Duration, Effect, Layer, Option } from "effect";
import * as Stats from "../domain/Stats.ts";
import { responseStatus } from "../domain/Attempt.ts";
import {
  Activity,
  type ActivityStep,
  type DestinationActivity,
  failedReadCap,
  retryingReadCap,
  type SourceActivity,
} from "./Activity.ts";
import { DeliveryRepository } from "./DeliveryRepository.ts";
import { RequestRepository } from "./RequestRepository.ts";
import {
  heldCountCap,
  seenSourcesCap,
  type SourceVerdictCounts,
  SourceVerdicts,
} from "./SourceVerdicts.ts";
import { StatsRepository } from "./StatsRepository.ts";

/** The window `verdicts` counts over: a day, as the overview's day is. */
export const verdictsWindow: Stats.Window = "24h";

export class ActivityOverview extends Context.Service<
  ActivityOverview,
  {
    /** The environment's activity over the window that ends now. */
    readonly over: (
      window: Stats.Window,
    ) => Effect.Effect<Activity, PersistenceError>;

    /**
     * The verdicts on each source's webhooks over the day that ends now
     * (`verdictsWindow`), when each last failed, and how many of each
     * source's requests are held now. One entry per source
     * named in `sources` (what the caller knows of, whether or not
     * anything came from it), and per source anything came from in the
     * day up to `seenSourcesCap` of the rest, the busiest first, by name;
     * how many more there are is `unlisted`. Each entry is two reads, so
     * names a sender chose cost no more than the cap.
     */
    readonly verdicts: (
      sources: ReadonlyArray<string>,
    ) => Effect.Effect<SourceVerdicts, PersistenceError>;
  }
>()("@durablehooks/delivery/application/ActivityOverview") {
  static readonly layer = Layer.effect(
    ActivityOverview,
    Effect.gen(function* () {
      const stats = yield* StatsRepository;
      const deliveries = yield* DeliveryRepository;
      const requests = yield* RequestRepository;

      const over = Effect.fn("ActivityOverview.over")(function* (
        window: Stats.Window,
      ) {
        yield* Effect.annotateCurrentSpan({
          "durablehooks.activity.window": window,
        });
        const { from, until, stepMillis } = Stats.span(
          window,
          yield* DateTime.now,
        );
        const range = { from, until };
        const length = DateTime.distance(from, until);
        const step = Duration.millis(stepMillis);

        const received = yield* stats.receivedBySource(range);
        const receivedBefore = yield* stats.receivedBySource({
          from: DateTime.subtractDuration(from, length),
          until: from,
        });
        const settled = yield* stats.settledByStep(range, step);
        const held = yield* stats.heldByStep(range, step);
        const bySource = yield* stats.settledBySource(range);
        const byDestination = yield* stats.settledByDestination(range);
        const durations = yield* stats.durations(range);
        const pending = yield* deliveries.pendingCount;
        const waiting = yield* deliveries.pendingByDestination(retryingReadCap);
        const stillFailed = yield* deliveries.failedByDestination({
          since: from,
          limit: failedReadCap,
        });
        // By destination and by source; past the cap none is known, not
        // even a destination's that was read whole: which of them the
        // read left out cannot be told.
        const stillFailedOf = <K>(
          key: (row: {
            readonly destination: string;
            readonly source: string | null;
          }) => K,
        ) => {
          const counts = new Map<K, number>();
          for (const row of stillFailed.rows) {
            counts.set(key(row), (counts.get(key(row)) ?? 0) + row.failed);
          }
          return (name: K): number | null =>
            stillFailed.more ? null : (counts.get(name) ?? 0);
        };
        const stillFailedTo = stillFailedOf((row) => row.destination);
        const stillFailedFrom = stillFailedOf((row) => row.source);

        const settledAt = new Map(
          settled.map((row) => [DateTime.toEpochMillis(row.at), row]),
        );
        const heldAt = new Map(
          held.map((row) => [DateTime.toEpochMillis(row.at), row.held]),
        );
        const steps: Array<ActivityStep> = [];
        for (
          let at = from;
          DateTime.isLessThan(at, until);
          at = DateTime.addDuration(at, step)
        ) {
          const row = settledAt.get(DateTime.toEpochMillis(at));
          steps.push({
            at,
            delivered: row?.delivered ?? 0,
            failed: row?.failed ?? 0,
            retried: row?.retried ?? 0,
            held: heldAt.get(DateTime.toEpochMillis(at)) ?? 0,
          });
        }

        const sources = new Map<string | null, SourceActivity>();
        const sourceNamed = (source: string | null): SourceActivity =>
          sources.get(source) ?? {
            source,
            received: 0,
            held: 0,
            delivered: 0,
            failed: 0,
            stillFailed: stillFailedFrom(source),
            retried: 0,
            pending: 0,
            retrying: 0,
          };
        for (const row of received) {
          sources.set(row.source, {
            ...sourceNamed(row.source),
            received: row.received,
            held: row.held,
          });
        }
        for (const row of bySource) {
          sources.set(row.source, {
            ...sourceNamed(row.source),
            delivered: row.delivered,
            failed: row.failed,
            retried: row.retried,
          });
        }
        // What waits now, on a source with something in the window, or
        // with deliveries retrying, whatever the window.
        for (const row of waiting.rows) {
          const known = sources.get(row.source);
          if (known === undefined && row.retrying === 0) continue;
          const source = known ?? sourceNamed(row.source);
          sources.set(row.source, {
            ...source,
            pending: source.pending + row.pending,
            retrying: source.retrying + row.retrying,
          });
        }

        // Every destination with something in the window, and every one
        // with deliveries retrying now: a destination that is down shows
        // whatever the window, as long as anything waits on it.
        const byName = new Map<string, DestinationActivity>();
        const destinationNamed = (destination: string): DestinationActivity =>
          byName.get(destination) ?? {
            destination,
            delivered: 0,
            failed: 0,
            stillFailed: stillFailedTo(destination),
            retried: 0,
            pending: 0,
            retrying: 0,
            nextAttemptAt: null,
            lastAttempt: null,
          };
        for (const row of byDestination) {
          byName.set(row.destination, {
            ...destinationNamed(row.destination),
            delivered: row.delivered,
            failed: row.failed,
            retried: row.retried,
          });
        }
        // The rows are by destination and source: a destination's are
        // added up, and it is listed if anything of it is retrying.
        const waitingOn = new Map<string, DestinationActivity>();
        for (const row of waiting.rows) {
          const destination =
            waitingOn.get(row.destination) ?? destinationNamed(row.destination);
          const next = destination.nextAttemptAt;
          waitingOn.set(row.destination, {
            ...destination,
            pending: destination.pending + row.pending,
            retrying: destination.retrying + row.retrying,
            nextAttemptAt:
              next === null ||
              (row.nextAttemptAt !== null &&
                DateTime.isLessThan(row.nextAttemptAt, next))
                ? (row.nextAttemptAt ?? next)
                : next,
          });
        }
        for (const [name, destination] of waitingOn) {
          if (byName.has(name) || destination.retrying > 0) {
            byName.set(name, destination);
          }
        }
        const destinations = yield* Effect.forEach(
          [...byName.values()],
          (destination) =>
            Effect.map(
              deliveries.lastAttemptTo(destination.destination),
              (last): DestinationActivity => ({
                ...destination,
                lastAttempt: Option.match(last, {
                  onNone: () => null,
                  onSome: (attempt) => ({
                    at: attempt.startedAt,
                    durationMillis: attempt.durationMillis,
                    outcome: attempt.outcome._tag,
                    status: responseStatus(attempt.outcome),
                  }),
                }),
              }),
            ),
        );

        const sum = (counts: ReadonlyArray<number>): number =>
          counts.reduce((total, count) => total + count, 0);
        const median = Stats.percentile(durations, 0.5);
        const p95 = Stats.percentile(durations, 0.95);

        return new Activity({
          window,
          from,
          until,
          stepMillis,
          received: sum(received.map((row) => row.received)),
          receivedBefore: sum(receivedBefore.map((row) => row.received)),
          held: sum(received.map((row) => row.held)),
          delivered: sum(steps.map((step) => step.delivered)),
          failed: sum(steps.map((step) => step.failed)),
          stillFailed: stillFailed.more
            ? null
            : sum(stillFailed.rows.map((row) => row.failed)),
          stillFailedMore: stillFailed.more,
          retried: sum(steps.map((step) => step.retried)),
          pending,
          responseMillis:
            median === null || p95 === null ? null : { median, p95 },
          steps,
          sources: [...sources.values()].sort(
            (a, b) => b.received - a.received,
          ),
          // A destination whose deliveries are being retried is failing
          // too, a day before they run out of retries and count as
          // failed: it comes before the ones with nothing wrong.
          destinations: destinations.sort(
            (a, b) =>
              b.failed - a.failed ||
              b.retrying - a.retrying ||
              b.retried - a.retried,
          ),
          retryingMore: waiting.more,
        });
      });

      const verdicts = Effect.fn("ActivityOverview.verdicts")(function* (
        named: ReadonlyArray<string>,
      ) {
        const { from, until } = Stats.span(verdictsWindow, yield* DateTime.now);
        const counted = yield* stats.receivedBySource({ from, until });
        const bySource = new Map<
          string,
          Omit<
            SourceVerdictCounts,
            "lastFailure" | "heldNow" | "heldFromSender"
          >
        >();
        for (const name of named) {
          bySource.set(name, {
            source: name,
            received: 0,
            verified: 0,
            failed: 0,
            held: 0,
            unchecked: 0,
          });
        }
        const asked = new Set(named);
        // A request whose path named no source is no source's.
        const seen = counted.flatMap((row) =>
          row.source === null ? [] : [{ ...row, source: row.source }],
        );
        const others = seen
          .filter((row) => !asked.has(row.source))
          .sort(
            (a, b) =>
              b.received - a.received ||
              (a.source < b.source ? -1 : a.source > b.source ? 1 : 0),
          );
        const listed = new Set([
          ...asked,
          ...others.slice(0, seenSourcesCap).map((row) => row.source),
        ]);
        for (const row of seen) {
          if (listed.has(row.source)) {
            bySource.set(row.source, {
              source: row.source,
              received: row.received,
              verified: row.verified,
              failed: row.failed,
              held: row.held,
              unchecked: Math.max(0, row.received - row.verified - row.failed),
            });
          }
        }
        const sources = yield* Effect.forEach(
          [...bySource.values()].sort((a, b) =>
            a.source < b.source ? -1 : a.source > b.source ? 1 : 0,
          ),
          (counts) =>
            Effect.gen(function* () {
              const last = yield* requests.lastFailure(counts.source);
              // One more than the cap says whether there are more.
              const held = yield* requests.heldCount({
                source: counts.source,
                limit: heldCountCap + 1,
              });
              // The sender's among them, read only where any is held, so a
              // source with none costs no third read.
              const fromSender =
                held === 0
                  ? 0
                  : yield* requests.heldCount({
                      source: counts.source,
                      limit: heldCountCap + 1,
                      origin: "sender",
                    });
              return {
                ...counts,
                lastFailure: Option.getOrNull(last),
                heldNow: {
                  count: Math.min(held, heldCountCap),
                  more: held > heldCountCap,
                },
                heldFromSender: {
                  count: Math.min(fromSender, heldCountCap),
                  more: fromSender > heldCountCap,
                },
              };
            }),
        );
        return new SourceVerdicts({
          from,
          until,
          sources,
          unlisted: Math.max(0, others.length - seenSourcesCap),
        });
      });

      return ActivityOverview.of({ over, verdicts });
    }),
  );
}
