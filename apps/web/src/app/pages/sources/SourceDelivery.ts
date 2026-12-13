/** Show the app's response separately from the sender's signature. Only
 * destinations still connected to this source participate. One failed
 * delivery can be replayed without running the successful handlers again. */
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Component } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { Code } from "#ui/code";
import { Dot, Status } from "#ui/status";
import { failureOf, Problem } from "../../components/Parts.ts";
import * as Timeline from "../../domain/Timeline.ts";
import { GetTimeline } from "../../queries/GetTimeline.ts";
import { SetupReplay } from "../setup/SetupReplay.ts";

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
            request.held
          )
            return "Checking delivery…";
          return destinations.map((destination) => {
            const lane = lanes.find(
              (entry) => entry.destination === destination,
            );
            const last = lane && Timeline.attemptsOf(lane).at(-1);
            return h.div
              .key(destination)
              .attr("data-destination", destination)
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
                      last !== undefined &&
                        lane.status !== "pending" &&
                        " · " + Timeline.outcomeWord(last),
                    ),
                lane?.status === "failed" &&
                  SetupReplay(h, {
                    key: lane.deliveryId,
                    props: {
                      environmentId,
                      requestId,
                      deliveryId: lane.deliveryId,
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
  Component.provide(GetTimeline.layer),
);
