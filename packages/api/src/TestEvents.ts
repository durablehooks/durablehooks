/**
 * Test events, as the API takes and answers them
 * (`POST /environments/:id/sources/:source/test`, docs/signatures.md):
 * a body and headers the client chose (a fixture's, `@durablehooks/
 * fixtures`, or its own), which the environment signs as the source's
 * scheme does, with the source's own secret, and receives as any webhook,
 * marked as a test. A `fault` makes it fail its check on purpose.
 *
 * The answer is what a client needs to say what happened without asking
 * again: the request, whether it was held, its verdict step by step, and
 * its deliveries. Never the headers it was signed with: there is no
 * endpoint that signs a body and hands the signature back
 * (`@durablehooks/signatures/application/TestEvents`).
 */
import type { Received } from "@durablehooks/delivery/application/Requests";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { maxBodyBytes } from "@durablehooks/delivery/domain/ReceivedRequest";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import { Fault } from "@durablehooks/signatures/domain/Fault";
import { Effect, Schema } from "effect";
import { RequestVerification } from "./Verdicts.ts";

/** A test event to send: its body as text, its headers, and a fault. */
export const TestEventPayload = Schema.Struct({
  /** The body, as text: a fixture's JSON, or the client's own. */
  body: Schema.String.check(
    Schema.isMaxLength(maxBodyBytes, {
      expected: `at most ${maxBodyBytes} characters`,
    }),
  ),
  /**
   * Headers to send with it, by name, as the provider sends them (a
   * fixture's), apart from the signature, which is made for it. Absent:
   * `content-type: application/json` alone.
   */
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  /** Absent: signed as the source's sender signs, to pass. */
  fault: Schema.optional(Fault),
});
export type TestEventPayload = typeof TestEventPayload.Type;

/** What became of a test event. */
export class TestEventReceived extends Schema.Class<TestEventReceived>(
  "@durablehooks/api/TestEventReceived",
)({
  /** The request it was stored as, marked as a test. */
  id: RequestId,
  receivedAt: Schema.DateTimeUtc,
  /** Failed verification under `enforce`: stored, and given no delivery. */
  held: Schema.Boolean,
  /** Its verdict, step by step; `null` when its source does not verify. */
  verification: Schema.NullOr(RequestVerification),
  /** One per destination routing connects its source to; none if held. */
  deliveries: Schema.Array(DeliveryId),
  /** The fault it was made with, if any. */
  fault: Schema.NullOr(Fault),
}) {}

const encodeVerification = Schema.encodeEffect(
  Schema.toCodecJson(Schema.NullOr(Verification)),
);
const decodeVerification = Schema.decodeUnknownEffect(
  Schema.toCodecJson(Schema.NullOr(RequestVerification)),
);

/** What was received, as the API answers it. */
export const receivedOf = (received: Received, fault: Fault | null) =>
  encodeVerification(received.request.verification).pipe(
    Effect.flatMap(decodeVerification),
    Effect.orDie,
    Effect.map(
      (verification) =>
        new TestEventReceived({
          id: received.request.id,
          receivedAt: received.request.receivedAt,
          held: received.held,
          verification,
          deliveries: received.deliveries,
          fault,
        }),
    ),
  );
