/** Show the app's response separately from the sender's signature. Only
 * destinations still connected to this source participate. One failed
 * delivery can be replayed without running the successful handlers again.
 *
 * A response is from the delivery's last attempt, which may predate a
 * `dh apply` that kept the destination's name and changed its URL. The
 * attempt's URL is compared with routing's, read from the page's cache,
 * exactly as the environment compares them to retarget a pending delivery
 * (`Deliveries.retarget`), and a response from elsewhere says so. Neither
 * URL is ever shown: one may carry credentials or a token. */
import type {
  AttemptStep,
  Lane,
} from "@durablehooks/delivery/domain/RequestTimeline";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { Component } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { Code } from "#ui/code";
import { Dot, Status } from "#ui/status";
import { failureOf, Problem } from "../../components/Parts.ts";
import * as Timeline from "../../domain/Timeline.ts";
import { GetRouting } from "../../queries/GetRouting.ts";
import { GetTimeline } from "../../queries/GetTimeline.ts";
import { SetupReplay } from "../setup/SetupReplay.ts";

/**
 * Where a lane's last attempt went, against where routing sends its
 * destination now: `current`, `previous` once routing points it at
 * another URL (or has another sender take it), and `unknown` when routing
 * could not be read, does not name it, or the attempt is from before its
 * URL was kept.
 */
export type SentTo = "current" | "previous" | "unknown";

export const sentTo = (
  lane: Lane,
  last: typeof AttemptStep.Type,
  routing: AppliedRouting | undefined,
): SentTo => {
  const destinations = routing?.definition.destinations;
  if (
    destinations === undefined ||
    last.url === null ||
    !Object.hasOwn(destinations, lane.destination)
  )
    return "unknown";
  const now = destinations[lane.destination];
  if (now === undefined) return "unknown";
  return now.url === last.url && (now.via ?? "dispatch") === lane.via
    ? "current"
    : "previous";
};

/** What a response from elsewhere adds after it. */
const sentToWords: Readonly<Record<SentTo, string>> = {
  current: "",
  previous: " · sent to a previous URL",
  unknown: " · URL may have changed since",
};

export const SourceDeliveryNoDeps = Html.component({
  name: "SourceDelivery",
  props: Schema.Struct({
    environmentId: EnvironmentId,
    requestId: RequestId,
    source: Schema.String,
    destinations: Schema.Array(Schema.String),
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: {
    // The page's own read, from the cache: no request of its own.
    routing: {
      query: GetRouting,
      args: ({ props: { environmentId } }) => ({ environmentId }),
    },
    timeline: {
      query: GetTimeline,
      args: ({ props: { environmentId, requestId } }) => ({
        environmentId,
        requestId,
      }),
    },
  },
}).make({
  init: () => ({}),
  update: {},
  view: (h) => {
    const { environmentId, requestId, source, destinations } = h.props;
    const read = h.queries.timeline;
    const routing = h.queries.routing;
    const current = AsyncResult.isSuccess(routing) ? routing.value : undefined;
    return h.div.class(cn("text-sm")).children(
      AsyncResult.match(read, {
        onInitial: () => "Checking delivery…",
        onFailure: (failed) => Problem(h, failureOf(failed)),
        onSuccess: ({ value: { request, lanes } }) => {
          if (
            request.id !== requestId ||
            request.environmentId !== environmentId ||
            request.source !== source ||
            request.test ||
            request.held ||
            AsyncResult.isInitial(routing)
          )
            return "Checking delivery…";
          return destinations.map((destination) => {
            const lane = lanes.find(
              (entry) => entry.destination === destination,
            );
            const last = lane && Timeline.attemptsOf(lane).at(-1);
            // A pending delivery's next attempt goes where routing points
            // then: only a response already settled can be from elsewhere.
            const settled =
              lane !== undefined &&
              last !== undefined &&
              lane.status !== "pending";
            const sent = settled ? sentTo(lane, last, current) : undefined;
            return h.div
              .key(destination)
              .attrs({
                "data-destination": destination,
                ...(sent !== undefined && { "data-sent-to": sent }),
              })
              .class(
                cn(
                  "flex items-center flex-wrap gap-x-3 gap-y-1 py-2 text-sm first:pt-0 last:pb-0",
                ),
              )
              .children(
                Code(h)
                  .class(cn("min-w-0 wrap-anywhere"))
                  .children(destination),
                lane === undefined
                  ? h.span
                      .class(cn("text-muted-foreground"))
                      .children("No delivery for this event")
                  : Status(h).children(
                      Dot(h, {
                        tone:
                          lane.status === "delivered"
                            ? "success"
                            : lane.status === "failed"
                              ? "destructive"
                              : "none",
                      }),
                      Timeline.laneLine(lane),
                      settled &&
                        " · " +
                          Timeline.outcomeWord(last) +
                          sentToWords[sent ?? "unknown"],
                    ),
                lane?.status === "failed" &&
                  SetupReplay(h, {
                    key: lane.deliveryId,
                    props: {
                      environmentId,
                      requestId,
                      deliveryId: lane.deliveryId,
                      // As the environment counts them: a replay is
                      // confirmed with these, not with those drawn.
                      attempts: Timeline.attemptCountOf(lane),
                      destination,
                    },
                  }),
              );
          });
        },
      }),
    );
  },
});
export const SourceDelivery = SourceDeliveryNoDeps.pipe(
  Component.provide([GetRouting.layer, GetTimeline.layer]),
);
