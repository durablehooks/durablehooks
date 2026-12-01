/**
 * The error for an issue that does not exist. Shared by the use case that
 * looks one up and by the API that answers with it.
 */
import { Schema } from "effect";
import { IssueId } from "../domain/IssueId.ts";

export class IssueNotFound extends Schema.TaggedError<IssueNotFound>()(
  "IssueNotFound",
  {
    id: IssueId,
  },
) {}
