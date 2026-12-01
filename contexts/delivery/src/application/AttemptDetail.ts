/**
 * One attempt whole, as the request's timeline shows it when it is chosen
 * (docs/timeline.md, "An attempt's detail"): the attempt, with its
 * response's headers as far as they were kept, and what its hand-out sent
 * beside the request's own headers, a signature described and never its
 * value. A read model, in its own module so the API and its clients can
 * name it without loading the use cases that read it.
 */
import { Schema } from "effect";
import { Attempt } from "../domain/Attempt.ts";
import { SentHeaders } from "../domain/SentHeaders.ts";

export class AttemptDetail extends Schema.Class<AttemptDetail>(
  "@durablehooks/delivery/AttemptDetail",
)({
  /**
   * The attempt. A response's `headers` are absent where they were not
   * kept: an attempt from before they were, or reported by a `dh listen`
   * from before.
   */
  attempt: Attempt,
  /**
   * What was sent beside the request's own headers. `null` where it was
   * not kept: an attempt from before it was, and the sweep giving up a
   * delivery no machine took, which sent nothing.
   */
  sent: Schema.NullOr(SentHeaders),
}) {}
