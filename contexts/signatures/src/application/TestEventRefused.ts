/**
 * A test event that cannot be made as it was asked for: a fault on a
 * source that does not verify (there is no check for it to fail), `stale`
 * on a scheme that signs no time, or a scheme that cannot sign at all.
 * Nothing was received. Plain values only, as it crosses from the
 * environment's object.
 */
import { Schema } from "effect";

export class TestEventRefused extends Schema.TaggedError<TestEventRefused>()(
  "TestEventRefused",
  {
    source: Schema.String,
    message: Schema.String,
  },
) {}
