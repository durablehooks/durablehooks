/**
 * The error for a request that is held: its verdict failed under
 * `enforce`, so nothing is delivered for it. A replay would deliver round
 * the check, so it is refused; the request is checked again instead, once
 * its source's secret is right (docs/signatures.md, "Checking again").
 * Shared by the use case that refuses and by the API that answers with it.
 */
import { Schema } from "effect";
import { RequestId } from "../domain/RequestId.ts";

export class RequestHeld extends Schema.TaggedError<RequestHeld>()(
  "RequestHeld",
  {
    id: RequestId,
    message: Schema.String,
  },
) {}

/** The refusal of a replay of a held request. */
export const refuseReplay = (id: RequestId): RequestHeld =>
  new RequestHeld({
    id,
    message:
      "This request failed verification and is held: it is not replayed round the check. Check it again once its source's secret is right.",
  });
