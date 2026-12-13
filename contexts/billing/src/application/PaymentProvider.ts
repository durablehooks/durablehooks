import { Context, type Effect, Schema } from "effect";
import type { Paid, Subscription } from "../domain/Subscription.ts";

export class PaymentFailure extends Schema.TaggedError<PaymentFailure>()(
  "PaymentFailure",
  { operation: Schema.String },
) {}
type Call<A> = Effect.Effect<A, PaymentFailure>;
export class PaymentProvider extends Context.Service<
  PaymentProvider,
  {
    readonly customer: (
      workspace: string,
      email: string,
      userId: string,
    ) => Call<string>;
    readonly checkout: (
      customer: string,
      plan: Paid,
      origin: string,
      existing?: string,
    ) => Call<{ id: string; url: string }>;
    readonly portal: (
      workspace: string,
      userId: string,
      origin: string,
    ) => Call<string>;
    readonly change: (subscription: Subscription, plan: Paid) => Call<void>;
    readonly current: (
      customer: string,
      workspace: string,
      previous?: string,
    ) => Call<{ subscription: Subscription | null; endedAt: number | null }>;
    readonly push: (
      customer: string,
      id: string,
      plan: Paid,
      quantity: number,
    ) => Call<void>;
  }
>()("@durablehooks/billing/PaymentProvider") {}
