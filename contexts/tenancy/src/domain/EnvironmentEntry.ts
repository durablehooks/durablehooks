/**
 * An environment's record as an operator sees it: the directory's
 * `Environment` without the machine it was last listened to from, and
 * without whose local environment it is (`localTo`). An operator may learn
 * whether a machine is listening, from the object's presence, but not
 * which, nor whose (docs/definition.md). Whether an environment is a
 * member's own to develop against tells an operator nothing they need to
 * suspend, resume or delete it, and with whose it is it would say which
 * person works on what: so it is left out, and a local environment reads
 * as any other, by the name it was given (`local`). Copied field by field
 * (`entryOf`), so a field added to `Environment` does not reach an
 * operator unless it is added here.
 *
 * It is a value of the domain, not of the use case that lists it, because
 * more than one answer of the control plane carries it: a workspace's, an
 * environment's, and each of a person's workspaces.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Schema } from "effect";
import type { Environment } from "./Environment.ts";
import { EnvironmentSlug } from "./EnvironmentSlug.ts";
import { DisplayName, WorkspaceId } from "./Workspace.ts";

export class EnvironmentEntry extends Schema.Class<EnvironmentEntry>(
  "@durablehooks/tenancy/EnvironmentEntry",
)({
  id: EnvironmentId,
  workspaceId: WorkspaceId,
  slug: EnvironmentSlug,
  name: DisplayName,
  createdAt: Schema.DateTimeUtc,
  /** The directory's copy of when it was suspended; `null` when it is not. */
  suspendedAt: Schema.NullOr(Schema.DateTimeUtc),
}) {}

/** What of an environment's record an operator is shown: the one way to make an entry. */
export const entryOf = (environment: Environment): EnvironmentEntry =>
  new EnvironmentEntry({
    id: environment.id,
    workspaceId: environment.workspaceId,
    slug: environment.slug,
    name: environment.name,
    createdAt: environment.createdAt,
    suspendedAt: environment.suspendedAt,
  });
