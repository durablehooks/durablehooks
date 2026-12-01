/**
 * What a tick or a run heard back from the service, call by call: the
 * status each call to ingest and to the API was answered with, or none.
 * From it the tick that tells judges whether each part of the service
 * could be reached (`domain/Reach.ts`).
 *
 * `listening` wraps the `Service` every use case calls, so each call is
 * noted where it is made, by whichever use case makes it (the routing,
 * the secrets the signed scenarios need, where to send, sending,
 * checking, replaying), without any of them passing its outcome back. A tick or a run gives its own record as the
 * `Hearing` reference, which a call reads as it runs, so ticks and runs
 * at once (the cron, `POST /tick`, `POST /runs`) each hear only their own
 * calls. Outside them nothing is noted.
 */
import { Context, Effect, Layer, Ref } from "effect";
import type { Part } from "../domain/Reach.ts";
import { Service, type ServiceError } from "./Service.ts";

export interface Heard {
  /** Notes a call to `part`, answered `status`; `null` for no answer. */
  readonly note: (part: Part, status: number | null) => Effect.Effect<void>;
  /** The statuses heard, by part. */
  readonly statuses: Effect.Effect<
    Readonly<Record<Part, ReadonlyArray<number | null>>>
  >;
}

/** A fresh record, for one tick or run. */
export const make: Effect.Effect<Heard> = Effect.map(
  Ref.make<Record<Part, ReadonlyArray<number | null>>>({ ingest: [], api: [] }),
  (ref) => ({
    note: (part, status) =>
      Ref.update(ref, (heard) => ({
        ...heard,
        [part]: [...heard[part], status],
      })),
    statuses: Ref.get(ref),
  }),
);

/** The record of the tick or run a call is made in; none outside them. */
export const Hearing = Context.Reference<Heard | null>(
  "acme/application/Hearing",
  { defaultValue: () => null },
);

const note = (part: Part, status: number | null) =>
  Effect.flatMap(Hearing, (heard) =>
    heard === null ? Effect.void : heard.note(part, status),
  );

/** An API call, noted: answered when it succeeds, as its error says when not. */
const api = <A>(call: Effect.Effect<A, ServiceError>) =>
  call.pipe(
    Effect.tap(() => note("api", 200)),
    Effect.tapError((error) => note("api", error.status)),
  );

/** The `Service` it is given, with every call noted in the tick's record. */
export const listening = Layer.effect(
  Service,
  Effect.map(Service, (service) =>
    Service.of({
      ingestOrigin: api(service.ingestOrigin),
      address: api(service.address),
      routing: api(service.routing),
      applyRouting: (routing) => api(service.applyRouting(routing)),
      secrets: api(service.secrets),
      setSourceSecret: (source, secret) =>
        api(service.setSourceSecret(source, secret)),
      destinationSecret: (destination) =>
        api(service.destinationSecret(destination)),
      request: (requestId) => api(service.request(requestId)),
      send: (url, webhook) =>
        Effect.tap(service.send(url, webhook), (ingested) =>
          note("ingest", ingested.status),
        ),
      deliveries: (requestId) => api(service.deliveries(requestId)),
      replay: (deliveryId) => api(service.replay(deliveryId)),
    }),
  ),
);
