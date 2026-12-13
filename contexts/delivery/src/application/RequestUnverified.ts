/**
 * The error for a replay of a request its source's check, as routing has
 * it now, would not let through: the source enforces verification, and
 * the request was never verified (stored before the source verified, or
 * failed while it only reported). A replay sends the bytes as they came,
 * so it would deliver round the check the person has since turned on.
 *
 * The request is not changed: it keeps its verdict, or its lack of one,
 * as evidence of how it arrived. A new test event, signed by the service
 * and checked now, is the way to exercise the handler instead. Shared by
 * the use case that refuses and by the API that answers with it.
 */
import { Schema } from "effect";
import { RequestId } from "../domain/RequestId.ts";

export class RequestUnverified extends Schema.TaggedError<RequestUnverified>()(
  "RequestUnverified",
  {
    id: RequestId,
    /** The source that enforces verification now. */
    source: Schema.String,
    message: Schema.String,
  },
) {}

/** The refusal of a replay of a request its source now would not let in. */
export const refuseUnverified = (
  id: RequestId,
  source: string,
): RequestUnverified =>
  new RequestUnverified({
    id,
    source,
    message: `Not replayed: ${source} now enforces signature verification, and this request was never verified. Send a new test event instead.`,
  });
