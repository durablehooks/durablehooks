/**
 * A notice: something the service tells whoever runs it, as data (docs/
 * notices.md). The Workers that see it happen put it on the notices queue;
 * the notifier Worker words it (`Wording.ts`) and posts it to Slack. A
 * notice is never text until then, so its wording is tested apart from
 * whoever sends it, and changing a sentence needs no change to a producer.
 *
 * Each kind is a `Schema.TaggedClass`, and `Notice` is their union. A kind
 * carries only identifiers, names, counts and times: never a webhook's body
 * or headers, an API key or any part of one, a session or a token, a
 * destination's URL or name, or a query string. An account's email address
 * and a workspace's name and slug are fine. A new kind is a class here, a
 * case in `channelOf` and in `Wording.ts`: the kinds already here do not
 * change for it.
 *
 * Identifiers are the sign-in system's, which the tenancy context brands;
 * this context may not import tenancy, so they are plain non-empty strings
 * here, as the usage ledger keeps a workspace's. An environment's is the
 * kernel's own `EnvironmentId`.
 *
 * A notice crosses the queue as its JSON form (`Schema.toCodecJson`), and
 * the queue's producers and its consumer may be deployed a moment apart: a
 * kind is never renamed, and a field added later is optional.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Schema } from "effect";
import type { Channel } from "./Channel.ts";

/** A person's account, by the sign-in system's identifier. */
export const AccountRef = Schema.NonEmptyString;
export type AccountRef = typeof AccountRef.Type;

/** A workspace, by the sign-in system's identifier of its organization. */
export const WorkspaceRef = Schema.NonEmptyString;
export type WorkspaceRef = typeof WorkspaceRef.Type;

/**
 * Why an address was let sign up, as the sign-in policy found it: on the
 * deployment's own list (`listed`), added by an operator in the control
 * plane (`added`), or an operator's own (`operator`).
 */
export const Admission = Schema.Literals(["listed", "added", "operator"]);
export type Admission = typeof Admission.Type;

/** A new account. */
export class SignedUp extends Schema.TaggedClass<SignedUp>()("SignedUp", {
  userId: AccountRef,
  email: Schema.String,
  /** The name given at sign-up, or null if none was. */
  name: Schema.NullOr(Schema.String),
  /** How the address was let in, or null if the sign-up's hook could not tell. */
  admission: Schema.NullOr(Admission),
  at: Schema.DateTimeUtc,
}) {}

/** A new workspace, made by one of its members. */
export class WorkspaceCreated extends Schema.TaggedClass<WorkspaceCreated>()(
  "WorkspaceCreated",
  {
    workspaceId: WorkspaceRef,
    name: Schema.String,
    slug: Schema.String,
    creatorId: AccountRef,
    creatorEmail: Schema.String,
    at: Schema.DateTimeUtc,
  },
) {}

/**
 * Who sent a delivery: the dispatcher Worker (`dispatch`), or a machine
 * running `dh listen` (`listen`). The delivery context's `DeliveryVia`,
 * which this context may not import.
 */
export const Sender = Schema.Literals(["dispatch", "listen"]);
export type Sender = typeof Sender.Type;

/**
 * An environment stored its first webhook ever. Sent by its object, once
 * for good. The source is the name the path gave (configuration, like a
 * workspace's name), or null when it named none; never anything of the
 * webhook itself.
 */
export class FirstRequest extends Schema.TaggedClass<FirstRequest>()(
  "FirstRequest",
  {
    environmentId: EnvironmentId,
    source: Schema.NullOr(Schema.String),
    at: Schema.DateTimeUtc,
  },
) {}

/**
 * An environment's first delivery to be delivered: a destination answered
 * one of its attempts with a 2xx. Sent by its object, once for good. Says
 * who sent it, and never where it went: no destination's URL or name.
 */
export class FirstDelivery extends Schema.TaggedClass<FirstDelivery>()(
  "FirstDelivery",
  {
    environmentId: EnvironmentId,
    via: Sender,
    at: Schema.DateTimeUtc,
  },
) {}

/**
 * An environment was listened to from a machine (`dh listen`) for the
 * first time. Sent by the API Worker when the directory had no machine for
 * it. Never which machine: operators are not shown that either.
 */
export class MachineLinked extends Schema.TaggedClass<MachineLinked>()(
  "MachineLinked",
  {
    environmentId: EnvironmentId,
    at: Schema.DateTimeUtc,
  },
) {}

/**
 * How an operator's action ended, as the operator log has it: done
 * (`succeeded`), refused or gone wrong and not done (`failed`), or stopped
 * part-way, so whether it took effect is not known (`interrupted`).
 */
export const ActionOutcome = Schema.Literals([
  "succeeded",
  "failed",
  "interrupted",
]);
export type ActionOutcome = typeof ActionOutcome.Type;

/**
 * What an operator's action was done to, as the operator log names it: a
 * kind (`environment`, `user`, `sign-up-address`...), that thing's
 * identifier, and what it was called then, where the log kept that (a
 * deleted environment's slug). Tenancy's `Target`, which this context may
 * not import.
 */
export const ActionTarget = Schema.Struct({
  kind: Schema.String,
  id: Schema.String,
  label: Schema.optionalKey(Schema.String),
});
export type ActionTarget = typeof ActionTarget.Type;

/**
 * An operator did something in the control plane, and it has ended: a row
 * of the operator log, sent by the admin Worker once its end was written.
 * Every action the log records but a sign-in (which is `OperatorSignedIn`),
 * including one named after this was written: the action is the log's
 * dotted name, worded where it is known and shown as it is where not.
 *
 * Only what the log's row holds: who, what, to what, the reason the
 * operator typed for the log, and how it ended. `recorded` is false when
 * the log's row could not be ended, so it still says `started`.
 */
export class OperatorActed extends Schema.TaggedClass<OperatorActed>()(
  "OperatorActed",
  {
    /** The operator log's row. */
    entryId: Schema.NonEmptyString,
    operatorEmail: Schema.String,
    /** The action's dotted name, such as `environment.suspend`. */
    action: Schema.NonEmptyString,
    target: Schema.NullOr(ActionTarget),
    /** Why, in the operator's words, or null if they gave none. */
    reason: Schema.NullOr(Schema.String),
    outcome: ActionOutcome,
    recorded: Schema.Boolean,
    /** When it started, as the log has it. */
    at: Schema.DateTimeUtc,
  },
) {}

/**
 * Someone signed in to the control plane with an operator's address, or
 * tried to: the log records only operators' addresses, so a refusal is a
 * wrong password for one (`failed`). Sent by the admin Worker once the
 * log's row was ended.
 */
export class OperatorSignedIn extends Schema.TaggedClass<OperatorSignedIn>()(
  "OperatorSignedIn",
  {
    entryId: Schema.NonEmptyString,
    email: Schema.String,
    /** The account signed in to, or null when it was refused. */
    operatorId: Schema.NullOr(AccountRef),
    outcome: ActionOutcome,
    recorded: Schema.Boolean,
    at: Schema.DateTimeUtc,
  },
) {}

export const Notice = Schema.Union([
  SignedUp,
  WorkspaceCreated,
  FirstRequest,
  FirstDelivery,
  MachineLinked,
  OperatorActed,
  OperatorSignedIn,
]);
export type Notice = typeof Notice.Type;

/** The channel each kind of notice is posted to. */
export const channelOf = (notice: Notice): Channel => {
  switch (notice._tag) {
    case "SignedUp":
    case "WorkspaceCreated":
    case "FirstRequest":
    case "FirstDelivery":
    case "MachineLinked":
    case "OperatorActed":
    case "OperatorSignedIn":
      return "growth";
  }
};
