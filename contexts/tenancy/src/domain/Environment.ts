/**
 * An environment as the directory knows it: who owns it and what it is
 * called. Its webhook data lives elsewhere, in the environment's own
 * database; this record is how a request finds that database and how access
 * to it is decided.
 *
 * It also carries a copy of whether an operator suspended it, for the
 * directory and for its tenants to see. The environment's own object holds
 * the truth and enforces it; this copy is written after it, and agrees with
 * it once the action that wrote both has succeeded.
 *
 * And the machine it was last listened to from (`LinkedMachine`), for its
 * tenants' list of environments. Operators are never shown which machine:
 * the control plane is given `EnvironmentEntry` (`EnvironmentEntry.ts`),
 * which does not have the field.
 *
 * And whose local environment it is, if it is one (`localTo`): every
 * member of a workspace may have one environment of their own, for
 * developing against with `dh listen` (docs/definition.md, "Local
 * environment"). It is an ordinary environment in every other way: its own
 * object, address, keys and routing, and every member of the workspace can
 * open it. Operators are not given this field either.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Effect, Schema } from "effect";
import { EnvironmentSlug } from "./EnvironmentSlug.ts";
import { LinkedMachine } from "./LinkedMachine.ts";
import { UserId } from "./UserId.ts";
import { DisplayName, WorkspaceId } from "./Workspace.ts";

export class Environment extends Schema.Class<Environment>(
  "@durablehooks/tenancy/Environment",
)({
  id: EnvironmentId,
  workspaceId: WorkspaceId,
  slug: EnvironmentSlug,
  name: DisplayName,
  createdAt: Schema.DateTimeUtc,
  /**
   * When an operator suspended it, or `null` when it is not suspended. A
   * suspended environment accepts no webhook and sends nothing; what it
   * holds can still be read. Absent from an older server's answer, which
   * is read as `null`.
   */
  suspendedAt: Schema.NullOr(Schema.DateTimeUtc).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
  /**
   * The machine `dh listen` last connected from, and when, or `null` when
   * none ever has. Not whether it is connected now: ask the environment's
   * presence. Absent from an older server's answer, which is read as
   * `null`.
   */
  machine: Schema.NullOr(LinkedMachine).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
  /**
   * The member whose local environment this is, or `null` for one shared
   * by the workspace. Set when it is made and never changed. Absent from
   * an older server's answer, which is read as `null`.
   */
  localTo: Schema.NullOr(UserId).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
}) {}

/** What a member's local environment is called when it is made. */
export const localName = "local";
