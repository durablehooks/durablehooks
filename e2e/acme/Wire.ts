/**
 * What Acme's control endpoints accept and answer, as Schemas.
 *
 * Acme's server checks requests with these, and the client in
 * `e2e/support/AcmeClient.ts` decodes answers with the same ones, so a test
 * and the server cannot drift apart. Bodies travel as base64, because a
 * webhook body is bytes and a test compares bytes.
 */
import { Schema } from "effect";

const Headers = Schema.Record(Schema.String, Schema.String);

/**
 * How a receiver answers. Everything is optional: a receiver nobody has
 * scripted answers 200 with `ok`.
 *
 * - `failFirst`: the first N requests get `failStatus` (500 unless given),
 *   the rest are answered as scripted.
 * - `delayMs`: wait this long before answering.
 * - `hang`: never answer, until `POST /reset`.
 * - `drop`: close the connection without answering.
 */
export const Behavior = Schema.Struct({
  status: Schema.optionalKey(Schema.Int),
  body: Schema.optionalKey(Schema.String),
  headers: Schema.optionalKey(Headers),
  delayMs: Schema.optionalKey(Schema.Int),
  failFirst: Schema.optionalKey(Schema.Int),
  failStatus: Schema.optionalKey(Schema.Int),
  hang: Schema.optionalKey(Schema.Boolean),
  drop: Schema.optionalKey(Schema.Boolean),
});
export type Behavior = typeof Behavior.Type;

/** One request a receiver was sent, exactly as it arrived. */
export const Received = Schema.Struct({
  receiver: Schema.String,
  /** 1 for the first request this receiver was sent, and so on. */
  number: Schema.Int,
  method: Schema.String,
  /** The path below `/hooks/<name>`, `/` when there is none. */
  path: Schema.String,
  /** The query string without its `?`, empty when there is none. */
  query: Schema.String,
  headers: Headers,
  bodyBase64: Schema.String,
  receivedAt: Schema.String,
});
export type Received = typeof Received.Type;

/** What a receiver has been sent. `complete` says the wait was met. */
export const ReceivedPage = Schema.Struct({
  receiver: Schema.String,
  count: Schema.Int,
  complete: Schema.Boolean,
  requests: Schema.Array(Received),
});
export type ReceivedPage = typeof ReceivedPage.Type;

/** Every receiver, for a dump when a test fails. */
export const Everything = Schema.Struct({
  receivers: Schema.Array(
    Schema.Struct({
      receiver: Schema.String,
      behavior: Behavior,
      requests: Schema.Array(Received),
    }),
  ),
});
export type Everything = typeof Everything.Type;

/**
 * A webhook for Acme to send. Give at most one of `json`, `text`, `base64`
 * and `size` (a body of that many bytes). `count` sends it that many times,
 * `concurrency` at once.
 */
export const Emit = Schema.Struct({
  to: Schema.String,
  method: Schema.optionalKey(Schema.String),
  headers: Schema.optionalKey(Headers),
  json: Schema.optionalKey(Schema.Unknown),
  text: Schema.optionalKey(Schema.String),
  base64: Schema.optionalKey(Schema.String),
  size: Schema.optionalKey(Schema.Int),
  count: Schema.optionalKey(Schema.Int),
  concurrency: Schema.optionalKey(Schema.Int),
});
export type Emit = typeof Emit.Type;

/** A provider's webhook: Acme chooses the payload and the headers. */
export const ProviderEmit = Schema.Struct({
  to: Schema.String,
  /** Stripe's event type, or GitHub's event name. */
  event: Schema.optionalKey(Schema.String),
  count: Schema.optionalKey(Schema.Int),
  concurrency: Schema.optionalKey(Schema.Int),
});
export type ProviderEmit = typeof ProviderEmit.Type;

/** What was sent, once, whatever the count. */
export const Sent = Schema.Struct({
  method: Schema.String,
  url: Schema.String,
  headers: Headers,
  bodyBase64: Schema.String,
});
export type Sent = typeof Sent.Type;

/** How the other side answered one send, or why nothing answered. */
export const Answer = Schema.Union([
  Schema.Struct({
    status: Schema.Int,
    headers: Headers,
    body: Schema.String,
  }),
  Schema.Struct({ error: Schema.String }),
]);
export type Answer = typeof Answer.Type;

export const Emitted = Schema.Struct({
  sent: Sent,
  /** The last answer to each send. */
  answers: Schema.Array(Answer),
  /**
   * How many sends were answered 503 and sent again, as providers do: 503
   * is how ingest says a webhook was not stored and should be sent again.
   */
  resent: Schema.Int,
});
export type Emitted = typeof Emitted.Type;
