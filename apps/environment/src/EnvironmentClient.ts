/**
 * How another Worker talks to one environment: the object's calls, with
 * arguments encoded and results decoded back into domain values.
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
import type {
  ListDeliveriesQuery,
  RecordAttemptInput,
} from "@durablehooks/delivery/application/Deliveries";
import type {
  IncomingRequest,
  ListRequestsQuery,
} from "@durablehooks/delivery/application/Requests";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import type { RequestId } from "@durablehooks/delivery/domain/RequestId";
import type { Window } from "@durablehooks/delivery/domain/Stats";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Effect, Option, Predicate, Schema } from "effect";
import {
  ActivityWire,
  AppliedRoutingWire,
  DeliveriesQueryWire,
  DeliveryDetailsWire,
  DeliveryDetailWire,
  DeliveryPageWire,
  DeliveryWire,
  DispatchJobWire,
  type EnvironmentRpc,
  ReceivedWire,
  RecordAttemptWire,
  RequestPageWire,
  RequestsQueryWire,
  RequestWire,
  RoutingDefinitionWire,
} from "./Environment.ts";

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
const decodeDeliveryDetail = decode(DeliveryDetailWire);
const decodeDeliveryDetails = decode(DeliveryDetailsWire);
const decodeActivity = decode(ActivityWire);
const encodeRequestsQuery = encode(RequestsQueryWire);
const encodeDeliveriesQuery = encode(DeliveriesQueryWire);
const decodeJob = decode(DispatchJobWire);
const decodeRouting = decode(AppliedRoutingWire);
const encodeAttempt = encode(RecordAttemptWire);
const encodeDefinition = encode(RoutingDefinitionWire);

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

/** The namespace a Worker gets from `yield* Environment.from(EnvironmentHost)`. */
export interface EnvironmentNamespace<Stub extends EnvironmentRpc> {
  readonly getByName: (name: string) => Stub;
}

export const make = <Stub extends EnvironmentRpc>(
  namespace: EnvironmentNamespace<Stub>,
  environmentId: EnvironmentId,
) => {
  // The object's name is the environment's identifier, so the same
  // environment always reaches the same instance.
  const stub = namespace.getByName(environmentId);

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

    getDelivery: (id: DeliveryId) =>
      reachable(stub.getDelivery(id)).pipe(
        Effect.flatMap(decodeDeliveryDetail),
      ),

    /** `None` when the delivery is not pending: there is nothing to send. */
    claimDelivery: (id: DeliveryId) =>
      reachable(stub.claimDelivery(id)).pipe(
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

    applyRouting: (definition: RoutingDefinition) =>
      encodeDefinition(definition).pipe(
        Effect.flatMap((wire) =>
          reachable(stub.applyRouting(environmentId, wire)),
        ),
        Effect.flatMap(decodeRouting),
      ),

    getRouting: () =>
      reachable(stub.getRouting()).pipe(Effect.flatMap(decodeRouting)),
  };
};
