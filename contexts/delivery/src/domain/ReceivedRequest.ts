/**
 * A request is one webhook exactly as a sender delivered it. It is the first
 * fact the system records, and it never changes: everything that happens to a
 * webhook afterwards (routing, deliveries, attempts, replays) refers back to
 * it.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Schema } from "effect";
import { HttpMethod } from "./HttpMethod.ts";
import { RequestId } from "./RequestId.ts";

/**
 * The largest body a request may carry: 5 MiB.
 *
 * A body is stored in one database row, and a Durable Object's SQLite caps a
 * row at 8 MB, so the limit leaves room for the request's other columns.
 */
export const maxBodyBytes = 5 * 1024 * 1024;

/**
 * Header names in lower case, each with its values joined by ", ", as the
 * Fetch API reports them.
 */
export const Headers = Schema.Record(Schema.String, Schema.String);
export type Headers = typeof Headers.Type;

/**
 * The exact bytes the sender sent. They are kept as bytes, never re-encoded
 * text, because a signature is computed over them.
 */
export const Body = Schema.Uint8Array.check(
  Schema.makeFilter((bytes) => bytes.byteLength <= maxBodyBytes, {
    expected: `at most ${maxBodyBytes} bytes`,
  }),
);
export type Body = typeof Body.Type;

/** A request without its body: what a list shows. */
export class ReceivedRequestSummary extends Schema.Class<ReceivedRequestSummary>(
  "@durablehooks/delivery/ReceivedRequestSummary",
)({
  id: RequestId,
  environmentId: EnvironmentId,
  receivedAt: Schema.DateTimeUtc,
  method: HttpMethod,
  /** The path after the ingest prefix, starting with "/". */
  path: Schema.String,
  /** The raw query string, without the leading "?". Empty when there is none. */
  query: Schema.String,
  /**
   * The source the path names, as whoever received the request read it.
   * `null` when the path names none, and for a request stored before
   * sources were recorded.
   */
  source: Schema.NullOr(Schema.String),
  /** The `content-type` header, when the sender set one. */
  contentType: Schema.NullOr(Schema.String),
  bodySize: Schema.Int,
}) {}

export class ReceivedRequest extends Schema.Class<ReceivedRequest>(
  "@durablehooks/delivery/ReceivedRequest",
)({
  id: RequestId,
  environmentId: EnvironmentId,
  receivedAt: Schema.DateTimeUtc,
  method: HttpMethod,
  /** The path after the ingest prefix, starting with "/". */
  path: Schema.String,
  /** The raw query string, without the leading "?". Empty when there is none. */
  query: Schema.String,
  /**
   * The source the path names, as whoever received the request read it.
   * `null` when the path names none, and for a request stored before
   * sources were recorded.
   */
  source: Schema.NullOr(Schema.String),
  headers: Headers,
  body: Body,
}) {
  get summary(): ReceivedRequestSummary {
    return new ReceivedRequestSummary({
      id: this.id,
      environmentId: this.environmentId,
      receivedAt: this.receivedAt,
      method: this.method,
      path: this.path,
      query: this.query,
      source: this.source,
      contentType: this.headers["content-type"] ?? null,
      bodySize: this.body.byteLength,
    });
  }
}
