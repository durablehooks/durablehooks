/**
 * The error for a request that does not exist. Shared by the use case that
 * looks one up and by the API that answers with it.
 */
import { Schema } from "effect";
import { RequestId } from "../domain/RequestId.ts";

export class RequestNotFound extends Schema.TaggedError<RequestNotFound>()(
  "RequestNotFound",
  {
    id: RequestId,
  },
) {}
