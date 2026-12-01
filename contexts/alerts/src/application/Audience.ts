/**
 * The port the alerter reads who an environment's alerts are for through:
 * the environment's name and its workspace's, and the addresses of the
 * members who are mailed. Read from the directory when each alert is sent,
 * so a member who joined since is told, and one who left is not.
 *
 * Only addresses an account has confirmed are mailed. A local environment
 * (one member's own) mails that member alone. `None` for an environment
 * the directory no longer has (deleted): its alerts are dropped.
 */
import { Context, type Effect, type Option } from "effect";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { NotSentNow } from "./SendFailures.ts";

export interface AudienceOf {
  readonly environment: string;
  /** `null` where there are no workspaces (sign-in off). */
  readonly workspace: string | null;
  readonly members: ReadonlyArray<string>;
}

export class Audience extends Context.Service<
  Audience,
  {
    readonly of: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<Option.Option<AudienceOf>, NotSentNow>;
  }
>()("@durablehooks/alerts/application/Audience") {}
