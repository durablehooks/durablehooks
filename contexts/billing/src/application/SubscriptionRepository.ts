import { Context, type Effect, Schema } from "effect";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Details } from "../domain/Subscription.ts";
import { PlanName } from "../domain/Plan.ts";

export const sweepSize = 50;
export const Account = Schema.Struct({
  workspace: Schema.String,
  plan: PlanName,
  details: Details,
  revision: Schema.Int,
  pending: Schema.Int,
  checked: Schema.Int,
});
export type Account = typeof Account.Type;
type Read<A> = Effect.Effect<A, PersistenceError>;
export class SubscriptionRepository extends Context.Service<
  SubscriptionRepository,
  {
    readonly read: (workspace: string) => Read<Account>;
    readonly list: (ids: readonly string[]) => Read<readonly Account[]>;
    readonly save: (
      current: Account,
      next: Details,
      now: number,
    ) => Read<boolean>;
    readonly pushed: (account: Account) => Read<void>;
    readonly owners: (
      workspace: string,
    ) => Read<readonly { userId: string; email: string }[]>;
    readonly environments: (
      workspace: string,
    ) => Read<readonly EnvironmentId[]>;
    readonly receive: (
      id: string,
      workspace: string,
      now: number,
    ) => Read<boolean>;
    readonly due: (at: number, after?: string) => Read<readonly string[]>;
    readonly finish: (workspace: string, through: number) => Read<void>;
  }
>()("@durablehooks/billing/SubscriptionRepository") {}
