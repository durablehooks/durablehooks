/**
 * The service Acme is a customer of, as a customer reaches it: ingest, to
 * send webhooks to, and the public management API, with the environment's
 * key. Each method is one fetch, so a tick can count what it spends.
 *
 * The HTTP implementation is `adapters/ServiceHttp.ts`; the tests drive
 * the whole loop against an in-memory model of the service instead.
 */
import { Context, type Effect, type Redacted, Schema } from "effect";
import type { Webhook } from "../domain/Webhook.ts";
import type { RoutingDocument } from "../domain/Routing.ts";
import type { SaidDelivery, SaidRequest } from "../domain/Said.ts";

/** The service could not be asked, or did not answer as it should. */
export class ServiceError extends Schema.TaggedError<ServiceError>()(
  "ServiceError",
  {
    operation: Schema.String,
    /** The status it answered with; `null` when nothing answered. */
    status: Schema.NullOr(Schema.Int),
    message: Schema.String,
  },
) {}

/**
 * What became of ingest's answer: `read`, and what Acme expects;
 * `malformed`, read whole and not what is expected; `unreadable`, never
 * read whole (cut off, or not finished in time).
 */
export type IngestAnswer = "read" | "malformed" | "unreadable";

/** A secret the environment has, as the API lists it: never the secret itself. */
export interface SecretState {
  /** `source` or `destination`. */
  readonly kind: string;
  readonly name: string;
  /** Its last four characters. */
  readonly lastFour: string;
}

/** How ingest answered a webhook. */
export interface Ingested {
  /** The status; `0` when nothing answered. */
  readonly status: number;
  /** Why nothing answered, what a refusal said, or what was wrong with an answer, briefly. */
  readonly error: string | null;
  /** `null` when nothing answered. */
  readonly answer: IngestAnswer | null;
  /**
   * The request ingest stored: named by a 200, and by a 401, which stores
   * the webhook and holds it.
   */
  readonly requestId: string | null;
  /** The deliveries ingest said it made; `null` when it did not say. */
  readonly deliveryIds: ReadonlyArray<string> | null;
}

export class Service extends Context.Service<
  Service,
  {
    /** Where ingest is served: `GET /v1/addresses`. */
    readonly ingestOrigin: Effect.Effect<string, ServiceError>;
    /** The environment's address in `/in/<address>`: its slug. */
    readonly address: Effect.Effect<string, ServiceError>;
    readonly routing: Effect.Effect<RoutingDocument, ServiceError>;
    /** Applies routing, and gives it back as the service now holds it. */
    readonly applyRouting: (
      routing: RoutingDocument,
    ) => Effect.Effect<RoutingDocument, ServiceError>;
    /** The secrets the environment has: `GET .../secrets`. */
    readonly secrets: Effect.Effect<ReadonlyArray<SecretState>, ServiceError>;
    /** Sets a source's secret: `PUT .../sources/:source/secret`. */
    readonly setSourceSecret: (
      source: string,
      secret: Redacted.Redacted<string>,
    ) => Effect.Effect<void, ServiceError>;
    /** A destination's signing secret: `GET .../destinations/:destination/secret`. */
    readonly destinationSecret: (
      destination: string,
    ) => Effect.Effect<Redacted.Redacted<string>, ServiceError>;
    /** A request's verdict: `GET .../requests/:id`. */
    readonly request: (
      requestId: string,
    ) => Effect.Effect<SaidRequest, ServiceError>;
    /** Posts a webhook to `<ingest base>/<source>`. Never fails: no answer is an answer. */
    readonly send: (url: string, webhook: Webhook) => Effect.Effect<Ingested>;
    /** Every delivery a request was given, with its attempts. */
    readonly deliveries: (
      requestId: string,
    ) => Effect.Effect<ReadonlyArray<SaidDelivery>, ServiceError>;
    /** Replays a delivery: `POST .../deliveries/:id/replay`. */
    readonly replay: (deliveryId: string) => Effect.Effect<void, ServiceError>;
  }
>()("acme/application/Service") {}
