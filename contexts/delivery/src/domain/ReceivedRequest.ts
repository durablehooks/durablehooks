/**
 * A request is one webhook exactly as a sender delivered it. It is the first
 * fact the system records, and it never changes: everything that happens to a
 * webhook afterwards (routing, deliveries, attempts, replays) refers back to
 * it.
 *
 * Beside what arrived it keeps its verdict (`Verification.ts`), its
 * caller's reading of whether the sender proved who it is, and whether it
 * is a test event. A request whose verdict failed under `enforce` is
 * **held**: it is given no delivery.
 *
 * And what it says it is about, its event type (`EventType.ts`), read
 * from its headers and body once, when it is received.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Effect, Schema } from "effect";
import { HttpMethod } from "./HttpMethod.ts";
import { RequestId } from "./RequestId.ts";
import { isHeld, Verification } from "./Verification.ts";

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

/**
 * The request's verdict, or `null` when its source does not verify. Absent
 * from an older server's answer and from every request stored before
 * verdicts were, which read as `null`; a request made without one has
 * none.
 */
const VerificationField = Schema.NullOr(Verification).pipe(
  Schema.withDecodingDefaultKey(Effect.succeed(null)),
  Schema.withConstructorDefault(Effect.succeed(null)),
);

/**
 * Whether the request is a test event, sent by Durablehooks itself rather
 * than by a sender. Read as `false` where it is absent, as `verification`.
 */
const TestField = Schema.Boolean.pipe(
  Schema.withDecodingDefaultKey(Effect.succeed(false)),
  Schema.withConstructorDefault(Effect.succeed(false)),
);

/**
 * The request's event type (`EventType.ts`): `invoice.paid`, `push`.
 * `null` when nothing in it says, and for every request stored before
 * event types were read; absent from an older server's answer, which
 * reads as `null`.
 */
const EventTypeField = Schema.NullOr(Schema.String).pipe(
  Schema.withDecodingDefaultKey(Effect.succeed(null)),
  Schema.withConstructorDefault(Effect.succeed(null)),
);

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
  verification: VerificationField,
  test: TestField,
  eventType: EventTypeField,
}) {
  /** Failed verification under `enforce`, so given no delivery. */
  get held(): boolean {
    return isHeld(this.verification);
  }
}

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
  verification: VerificationField,
  test: TestField,
  eventType: EventTypeField,
}) {
  /** Failed verification under `enforce`, so given no delivery. */
  get held(): boolean {
    return isHeld(this.verification);
  }

  /** Publication IDs are reusable only for the identical encoded event. */
  hasBody(input: Uint8Array): boolean {
    return (
      this.body.length === input.length &&
      this.body.every((byte, i) => byte === input[i])
    );
  }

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
      verification: this.verification,
      test: this.test,
      eventType: this.eventType,
    });
  }
}
