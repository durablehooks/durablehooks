/**
 * Who is looking at the control plane. It decides what the app shows
 * before anything else does: someone signed out has only the way in, and
 * someone signed in who is not an operator (their address was taken off the
 * list since they signed in) has only the way out.
 */
import { Operator } from "@durablehooks/tenancy/domain/Operator";
import { UiSchema } from "@effect/ui";
import { Schema } from "effect";

export const Viewer = UiSchema.TaggedEnum({
  SignedOut: {},
  /** Signed in with an account that is not an operator's. */
  NotOperator: {
    /** The account's address, when the session could be read. */
    email: Schema.NullOr(Schema.String),
  },
  Operator: { operator: Operator },
});
export type Viewer = typeof Viewer.Type;
