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
 * here, as the usage ledger keeps a workspace's.
 *
 * A notice crosses the queue as its JSON form (`Schema.toCodecJson`), and
 * the queue's producers and its consumer may be deployed a moment apart: a
 * kind is never renamed, and a field added later is optional.
 */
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

export const Notice = Schema.Union([SignedUp, WorkspaceCreated]);
export type Notice = typeof Notice.Type;

/** The channel each kind of notice is posted to. */
export const channelOf = (notice: Notice): Channel => {
  switch (notice._tag) {
    case "SignedUp":
    case "WorkspaceCreated":
      return "growth";
  }
};
