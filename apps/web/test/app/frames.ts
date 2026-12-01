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
  RequestCheckedAgain,
  RequestReceived,
} from "@durablehooks/delivery/domain/DeliveryEvent";
import {
  IssueEvent,
  IssueOpened,
  IssueResolved,
} from "@durablehooks/delivery/domain/IssueEvent";
import { IssueId } from "@durablehooks/delivery/domain/IssueId";
import { RoutingApplied } from "@durablehooks/routing/domain/RoutingEvent";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import {
  SecretEvent,
  SecretRolled,
  SecretSet,
} from "@durablehooks/signatures/domain/SecretEvent";
import { DateTime, Schema } from "effect";
import { deliveryId, environmentId, requestId } from "./fixtures.ts";

const at = DateTime.makeUnsafe("2026-11-27T12:00:00Z");

const encodeDelivery = Schema.encodeSync(Schema.toCodecJson(DeliveryEvent));
const encodeRouting = Schema.encodeSync(Schema.toCodecJson(RoutingApplied));
const encodeSecret = Schema.encodeSync(Schema.toCodecJson(SecretEvent));
const encodeIssue = Schema.encodeSync(Schema.toCodecJson(IssueEvent));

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

/** Row `sequence`: request `n` arrived, failed verification, and is held. */
export const receivedHeld = (sequence: number, n = 1) =>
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
        query: "",
        source: "stripe",
        contentType: null,
        verification: new Verification({
          status: "failed",
          mode: "enforce",
          reason: "NoMatch",
          scheme: "stripe",
          check: { steps: [], verdict: { _tag: "Failed" } },
        }),
        test: false,
      }),
    ),
  );

/** Row `sequence`: held request `n` checked again, and delivered. */
export const checkedAgain = (sequence: number, n = 1) =>
  change(
    sequence,
    "RequestCheckedAgain",
    encodeDelivery(
      new RequestCheckedAgain({
        requestId: requestId(n),
        environmentId,
        occurredAt: at,
        source: "stripe",
        outcome: "verified",
        verification: new Verification({
          status: "verified",
          mode: "enforce",
          reason: null,
          scheme: "stripe",
          check: { steps: [], verdict: { _tag: "Verified" } },
        }),
        deliveries: 1,
      }),
    ),
  );

/** Row `sequence`: a source's secret set, or a destination's rolled. */
export const secretChanged = (sequence: number, rolled = false) =>
  change(
    sequence,
    rolled ? "SecretRolled" : "SecretSet",
    encodeSecret(
      rolled
        ? new SecretRolled({
            kind: "destination",
            name: "app",
            lastFour: "2222",
            previousLastFour: "1111",
            previousUntil: null,
            occurredAt: at,
          })
        : new SecretSet({
            kind: "source",
            name: "stripe",
            lastFour: "1111",
            occurredAt: at,
          }),
    ),
  );

/**
 * Row `sequence`: delivery `n`, of request `n`, delivered at its first
 * attempt. `request: null` makes a row written before a delivery's rows
 * named their request.
 */
export const attempted = (
  sequence: number,
  n = 1,
  request: number | null = n,
) =>
  change(
    sequence,
    "AttemptRecorded",
    encodeDelivery(
      new AttemptRecorded({
        attemptId: AttemptId.make("att_01JDK3V8Q2Z5X7W9B4N6M0R101"),
        deliveryId: deliveryId(n),
        ...(request === null ? {} : { requestId: requestId(request) }),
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

/** Row `sequence`: an issue opened, or with `resolved`, was resolved. */
export const issueChanged = (sequence: number, resolved = false) => {
  const about = {
    issueId: IssueId.make("iss_01JDK3V8Q2Z5X7W9B4N6M0R101"),
    environmentId,
    occurredAt: at,
    destination: "billing",
    kind: "503",
    attemptsFailed: 1,
    deliveriesAffected: 1,
  };
  const event = resolved
    ? new IssueResolved({
        ...about,
        by: "usr_1",
        deliveryId: null,
        requestId: null,
      })
    : new IssueOpened({
        ...about,
        deliveryId: deliveryId(1),
        requestId: requestId(1),
        attemptId: AttemptId.make("att_01JDK3V8Q2Z5X7W9B4N6M0R101"),
      });
  return change(sequence, event._tag, encodeIssue(event));
};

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
