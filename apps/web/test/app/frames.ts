/**
 * Frames a watcher's socket carries (`@durablehooks/api/Relay`), made the
 * way the environment makes them, for the tests of what the dashboard does
 * with them: as values for the rules, and as the text on the wire for the
 * service.
 */
import * as Relay from "@durablehooks/api/Relay";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import {
  AttemptRecorded,
  DeliveryEvent,
  RequestReceived,
} from "@durablehooks/delivery/domain/DeliveryEvent";
import { RoutingApplied } from "@durablehooks/routing/domain/RoutingEvent";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { DateTime, Schema } from "effect";
import { deliveryId, environmentId, requestId } from "./fixtures.ts";

const at = DateTime.makeUnsafe("2026-11-27T12:00:00Z");

const encodeDelivery = Schema.encodeSync(Schema.toCodecJson(DeliveryEvent));
const encodeRouting = Schema.encodeSync(Schema.toCodecJson(RoutingApplied));

/** The first frame: the stream starts after `after`. */
export const watching = (
  after: number,
  options: {
    readonly missed?: boolean;
    readonly heartbeatSeconds?: number;
  } = {},
) =>
  new Relay.Watching({
    heartbeatSeconds: options.heartbeatSeconds ?? 30,
    reconnectWithinSeconds: 3600,
    after,
    missed: options.missed ?? false,
  });

/** Who is listening changed: a machine connected, was replaced, or left. */
export const listenerChanged = () => new Relay.ListenerChanged({});

const change = (sequence: number, kind: string, payload: Schema.Json) =>
  new Relay.Change({
    sequence,
    occurredAt: at,
    kind,
    subjectId: "subject",
    payload,
  });

/** Row `sequence`: request `n` arrived. */
export const received = (sequence: number, n = 1) =>
  change(
    sequence,
    "RequestReceived",
    encodeDelivery(
      new RequestReceived({
        requestId: requestId(n),
        environmentId,
        occurredAt: at,
        method: "POST",
        path: "/stripe",
        bodySize: 2,
      }),
    ),
  );

/** Row `sequence`: delivery `n` delivered at its first attempt. */
export const attempted = (sequence: number, n = 1) =>
  change(
    sequence,
    "AttemptRecorded",
    encodeDelivery(
      new AttemptRecorded({
        attemptId: AttemptId.make("att_01JDK3V8Q2Z5X7W9B4N6M0R101"),
        deliveryId: deliveryId(n),
        environmentId,
        occurredAt: at,
        number: 1,
        succeeded: true,
        responseStatus: 200,
        deliveryStatus: "delivered",
        nextAttemptAt: null,
      }),
    ),
  );

/** Row `sequence`: routing applied. */
export const routed = (sequence: number) =>
  change(
    sequence,
    "RoutingApplied",
    encodeRouting(
      new RoutingApplied({
        environmentId,
        version: 2,
        occurredAt: at,
        definition: Schema.decodeUnknownSync(RoutingDefinition)({
          destinations: {},
          connections: [],
        }),
      }),
    ),
  );

/** Row `sequence`: a kind of event this build has never heard of. */
export const unknown = (sequence: number) =>
  change(sequence, "SomethingAddedTomorrow", { what: "new" });

/** A frame as the text the socket carries. */
export const text = Schema.encodeSync(Relay.WatchFrame);
