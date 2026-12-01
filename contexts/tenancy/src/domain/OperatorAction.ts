/**
 * One thing an operator did in the control plane, as the operator log keeps
 * it: when, who, what was done and to what, the reason they gave, and how it
 * ended.
 *
 * An action is written before it is done, as `started`, and ended after. A
 * row that stays `started` is one whose end could not be recorded: it may
 * or may not have happened, and it is never missing from the log. What an
 * action was done to is named by a kind and an identifier only. Nothing of
 * a tenant's webhooks (a body, a header) ever goes in a row.
 */
import * as PrefixedId from "@durablehooks/kernel/PrefixedId";
import { type DateTime, Schema } from "effect";
import { UserId } from "./UserId.ts";

const prefixed = PrefixedId.prefix("opa");

export const OperatorActionId = prefixed.schema.pipe(
  Schema.brand("OperatorActionId"),
);
export type OperatorActionId = typeof OperatorActionId.Type;

export const generate = prefixed.generate(OperatorActionId);

/** Lower-case words joined by `-`, in parts joined by `.`, at most 64 long. */
const dotted = /^(?=.{1,64}$)[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/;

/**
 * What was done, such as `operator.sign-in` or `environment.suspend`: a name
 * from the code, never text an operator typed.
 */
export const ActionName = Schema.String.check(
  Schema.isPattern(dotted, {
    message: "Expected lower-case words joined by - and .",
  }),
).pipe(Schema.brand("ActionName"));
export type ActionName = typeof ActionName.Type;

/** What kind of thing an action was done to, such as `user` or `environment`. */
export const TargetKind = Schema.String.check(
  Schema.isPattern(dotted, {
    message: "Expected lower-case words joined by - and .",
  }),
);
export type TargetKind = typeof TargetKind.Type;

/**
 * What an action was done to: a kind and that thing's identifier, and what
 * it was called then, where the identifier alone would not say once the
 * thing is gone (a deleted environment's slug).
 */
export const Target = Schema.Struct({
  kind: TargetKind,
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  label: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  ),
});
export type Target = typeof Target.Type;

/** Why the operator did it, in their words. */
export const Reason = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(500),
);
export type Reason = typeof Reason.Type;

/**
 * How an action ended. `started` until it ends; `interrupted` when it was
 * stopped part-way, so whether it took effect is not known.
 */
export const Outcome = Schema.Literals([
  "started",
  "succeeded",
  "failed",
  "interrupted",
]);
export type Outcome = typeof Outcome.Type;

/** The action a sign-in to the control plane with a password is recorded as. */
export const signIn = ActionName.make("operator.sign-in");

/** The action a sign-in to the control plane with a passkey is recorded as. */
export const passkeySignIn = ActionName.make("operator.passkey-sign-in");

/** How an operator signed in, and the action each way is recorded as. */
export type SignInWay = "password" | "passkey";
export const signInAction = (way: SignInWay): ActionName =>
  way === "passkey" ? passkeySignIn : signIn;

export class OperatorAction extends Schema.Class<OperatorAction>(
  "@durablehooks/tenancy/OperatorAction",
)({
  id: OperatorActionId,
  at: Schema.DateTimeUtc,
  /**
   * The operator's account. Unknown only for a sign-in that did not
   * succeed: until it does, the address is all there is.
   */
  operatorUserId: Schema.NullOr(UserId),
  operatorEmail: Schema.String,
  action: ActionName,
  target: Schema.NullOr(Target),
  reason: Schema.NullOr(Reason),
  outcome: Outcome,
  endedAt: Schema.NullOr(Schema.DateTimeUtc),
}) {
  /** An action about to be done. */
  static started(input: {
    readonly id: OperatorActionId;
    readonly at: DateTime.Utc;
    readonly operatorUserId: UserId | null;
    readonly operatorEmail: string;
    readonly action: ActionName;
    readonly target?: Target | undefined;
    readonly reason?: Reason | undefined;
  }): OperatorAction {
    return new OperatorAction({
      id: input.id,
      at: input.at,
      operatorUserId: input.operatorUserId,
      operatorEmail: input.operatorEmail,
      action: input.action,
      target: input.target ?? null,
      reason: input.reason ?? null,
      outcome: "started",
      endedAt: null,
    });
  }
}
