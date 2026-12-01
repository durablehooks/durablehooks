/**
 * A test alert was asked for, and nobody is to be told: mail is off and no
 * webhook is set.
 */
import { Schema } from "effect";

export class NothingToAlert extends Schema.TaggedError<NothingToAlert>()(
  "NothingToAlert",
  {},
) {}
