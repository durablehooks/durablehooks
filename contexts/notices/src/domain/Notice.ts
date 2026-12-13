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
import { ErrorGroup } from "./ErrorGroups.ts";
import { Check, Found } from "./Found.ts";

/** A person's account, by the sign-in system's identifier. */
export const AccountRef = Schema.NonEmptyString;
export type AccountRef = typeof AccountRef.Type;

/** A workspace, by the sign-in system's identifier of its organization. */
export const WorkspaceRef = Schema.NonEmptyString;
export type WorkspaceRef = typeof WorkspaceRef.Type;

/**
 * Why an address was let sign up, as the sign-in policy found it: on the
 * deployment's own list (`listed`), added by an operator in the control
 * plane (`added`), invited to a workspace by a member (`invited`), or an
 * operator's own (`operator`).
 */
export const Admission = Schema.Literals([
  "listed",
  "added",
  "invited",
  "operator",
]);
export type Admission = typeof Admission.Type;

/** A new account. */
export class SignedUp extends Schema.TaggedClass<SignedUp>()("SignedUp", {
  userId: AccountRef,
  email: Schema.String,
  /** The name given at sign-up, or null if none was. */
  name: Schema.NullOr(Schema.String),
  /** How the address was let in, or null if the sign-up's hook could not tell. */
  admission: Schema.NullOr(Admission),
  /**
   * `true` when nothing above let the address in, but the deployment's
   * sign-up is open to anyone; sent with `admission` null, and absent
   * otherwise. It is a field of its own, not an `Admission`, so a notifier
   * deployed before sign-up could be open still decodes the notice (and
   * says no way in) rather than drop it.
   */
  open: Schema.optionalKey(Schema.Literal(true)),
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
 * log's row was ended. `way` is how: with the password
 * (`operator.sign-in` in the log) or with a passkey
 * (`operator.passkey-sign-in`).
 */
export class OperatorSignedIn extends Schema.TaggedClass<OperatorSignedIn>()(
  "OperatorSignedIn",
  {
    entryId: Schema.NonEmptyString,
    email: Schema.String,
    /** The account signed in to, or null when it was refused. */
    operatorId: Schema.NullOr(AccountRef),
    way: Schema.Literals(["password", "passkey"]),
    outcome: ActionOutcome,
    recorded: Schema.Boolean,
    at: Schema.DateTimeUtc,
  },
) {}

/**
 * One of the notifier's scheduled checks found something (`Found.ts`), and
 * it is new, or still true once its cool-down has passed (`Cooldown.ts`).
 * Made by the notifier itself, never by another Worker.
 */
export class Finding extends Schema.TaggedClass<Finding>()("Finding", {
  found: Found,
  /**
   * When it was first said, if this says it again: it has been true at
   * least since then. Null when it is new.
   */
  since: Schema.NullOr(Schema.DateTimeUtc),
  /** When the check ran. */
  at: Schema.DateTimeUtc,
}) {}

/**
 * Something a check said is wrong is not any more: the operators' list can
 * be read again, the canary is back. Only for the checks whose findings are
 * states (`recovers` in `Cooldown.ts`).
 */
export class Recovered extends Schema.TaggedClass<Recovered>()("Recovered", {
  check: Check,
  /** The finding's key, as its cool-down was kept. */
  key: Schema.NonEmptyString,
  /** When it was first said. */
  since: Schema.DateTimeUtc,
  at: Schema.DateTimeUtc,
}) {}

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * A count over the digest's day, and over the day before it, to say how
 * it moved.
 */
export const Figure = Schema.Struct({ now: Count, before: Count });
export type Figure = typeof Figure.Type;

/** One of the day's busiest workspaces, by webhooks received. */
export const BusyWorkspace = Schema.Struct({
  /** Null for the environments the ledger holds no workspace for. */
  workspaceId: Schema.NullOr(Schema.NonEmptyString),
  /** Its name, or null when the directory does not have it. */
  name: Schema.NullOr(Schema.String),
  requests: Count,
});
export type BusyWorkspace = typeof BusyWorkspace.Type;

/**
 * The daily digest: the 24 hours to `until` against the 24 before, from
 * the directory (sign-ups, workspaces made, what there is in all) and the
 * usage ledger (what was received, delivered and attempted, and by whom).
 * Made by the notifier once a day.
 */
export class Digest extends Schema.TaggedClass<Digest>()("Digest", {
  from: Schema.DateTimeUtc,
  until: Schema.DateTimeUtc,
  signUps: Figure,
  workspacesCreated: Figure,
  /** Workspaces any of whose environments counted anything. */
  activeWorkspaces: Figure,
  /** Webhooks received and stored. */
  requests: Figure,
  delivered: Figure,
  failed: Figure,
  /** Every attempt, the dispatcher's and machines' (`dh listen`). */
  attempts: Figure,
  /** The busiest five, most first; only those that received any. */
  busiest: Schema.Array(BusyWorkspace),
  /** What there is in all, now. */
  people: Count,
  workspaces: Count,
  environments: Count,
  at: Schema.DateTimeUtc,
}) {}

/**
 * Errors another Worker had in one invocation, or a few, grouped by
 * signature (`ErrorGroups.ts`), each with how many times and one of them,
 * cleaned (`ErrorTrace.ts`). Sent by the notifier's tail handler to the
 * notices queue, and never posted as it is: the notifier's consumer counts
 * each against its cool-down, and says only what is new (`NewErrors`).
 */
export class ErrorsSeen extends Schema.TaggedClass<ErrorsSeen>()("ErrorsSeen", {
  groups: Schema.Array(ErrorGroup),
  at: Schema.DateTimeUtc,
}) {}

/**
 * Errors not seen before, or not for their cool-down: one, or in a flood
 * the most frequent of many, with how many more there were. Made by the
 * notifier itself.
 */
export class NewErrors extends Schema.TaggedClass<NewErrors>()("NewErrors", {
  groups: Schema.Array(ErrorGroup),
  /** How many more new ones there were than are listed. */
  more: Count,
  at: Schema.DateTimeUtc,
}) {}

/**
 * Errors that kept happening after they were said: each with how many
 * times since it was last said, most first, and how many more there were
 * than are listed. Made by the notifier's hourly job, one for each thread
 * its errors were first said in (`thread`, the key of that thread,
 * `Threading.ts`), and one, with no thread, for those said in none.
 */
export class ErrorsRolledUp extends Schema.TaggedClass<ErrorsRolledUp>()(
  "ErrorsRolledUp",
  {
    groups: Schema.Array(ErrorGroup),
    more: Count,
    at: Schema.DateTimeUtc,
    /** The thread to reply in, by its key (`error:<signature>`). */
    thread: Schema.optionalKey(Schema.NonEmptyString),
  },
) {}

/**
 * The commit a deploy is of, and its run: what CI knows of it. The subject
 * (the commit message's first line) and who pushed it are text a person
 * chose, escaped like any name when worded.
 */
const deployFields = {
  /** The stage deployed: `prod`. */
  stage: Schema.NonEmptyString,
  /** Workflow run ID, suffixed with the attempt on reruns. */
  runId: Schema.NonEmptyString,
  /** The run's page on GitHub. */
  runUrl: Schema.NonEmptyString,
  /** The commit's short SHA. */
  commit: Schema.NonEmptyString,
  /** The first line of its message. */
  subject: Schema.String,
  /** Who pushed it, by their GitHub login. */
  actor: Schema.String,
  at: Schema.DateTimeUtc,
};

/**
 * A deploy has started. Sent by CI (`.github/workflows/deploy.yml`) to the
 * notices queue over Cloudflare's API, in this JSON form, so CI needs
 * neither Slack's token nor a channel: the notifier holds both.
 */
export class DeployStarted extends Schema.TaggedClass<DeployStarted>()(
  "DeployStarted",
  deployFields,
) {}

/**
 * How a deploy ended: deployed (`succeeded`), the deploy itself failed
 * (`failed`), or it never ran, since an earlier step failed or the run was
 * cancelled (`skipped`).
 */
export const DeployOutcome = Schema.Literals([
  "succeeded",
  "failed",
  "skipped",
]);
export type DeployOutcome = typeof DeployOutcome.Type;

/**
 * What a failed deploy's output suggests: Cloudflare refused part of it
 * (a 403, an authentication error), so CI's token may lack a permission
 * the stack now needs.
 */
export const DeployHint = Schema.Literals(["cloudflare-refused"]);
export type DeployHint = typeof DeployHint.Type;

/** A deploy has ended. Sent by CI, as `DeployStarted` is. */
export class DeployEnded extends Schema.TaggedClass<DeployEnded>()(
  "DeployEnded",
  {
    ...deployFields,
    outcome: DeployOutcome,
    hint: Schema.NullOr(DeployHint),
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
  Finding,
  Recovered,
  Digest,
  ErrorsSeen,
  NewErrors,
  ErrorsRolledUp,
  DeployStarted,
  DeployEnded,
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
    case "Digest":
      return "usage";
    case "OperatorActed":
    case "OperatorSignedIn":
      return "growth";
    case "DeployStarted":
    case "DeployEnded":
      return "deploys";
    case "Finding":
    case "Recovered":
    case "ErrorsSeen":
    case "NewErrors":
    case "ErrorsRolledUp":
      return "alerts";
  }
};
