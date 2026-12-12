import { Context, type Effect, Schema } from "effect";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Paid, type Subscription } from "../domain/Subscription.ts";
import type { PeriodUsage } from "../domain/Terms.ts";
import type { BillingPeriod } from "../domain/BillingPeriod.ts";

export const Window = Schema.Struct({
  workspace: Schema.String,
  subscription: Schema.String,
  start: Schema.Int,
  end: Schema.Int,
  plan: Paid,
  allowance: Schema.Int,
  closed: Schema.NullOr(Schema.Int),
});
export type Window = typeof Window.Type;
export const Export = Schema.Struct({
  id: Schema.String,
  plan: Paid,
  quantity: Schema.Int,
});
type Read<A> = Effect.Effect<A, PersistenceError>;
export class BillingLedger extends Context.Service<
  BillingLedger,
  {
    readonly usage: (
      workspace: string,
      period: BillingPeriod,
    ) => Read<PeriodUsage>;
    readonly remember: (workspace: string, sub: Subscription) => Read<void>;
    readonly windows: (
      workspace: string,
      now: number,
    ) => Read<readonly Window[]>;
    readonly close: (period: Window, now: number) => Read<void>;
    readonly reserve: (period: Window, now: number) => Read<void>;
    readonly pending: (
      workspace: string,
      subscription: string,
    ) => Read<readonly (typeof Export.Type)[]>;
    readonly sent: (id: string, now: number) => Read<void>;
    readonly claimMail: (id: string, now: number) => Read<boolean>;
    readonly mailed: (id: string, now: number) => Read<void>;
  }
>()("@durablehooks/billing/BillingLedger") {}
