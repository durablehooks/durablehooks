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
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Effect, Schema } from "effect";
import { EnvironmentSlug } from "./EnvironmentSlug.ts";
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
}) {}
