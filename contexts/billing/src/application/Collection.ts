/** Reconcile against current provider state. Webhook order and contents
 * never decide entitlements. Save before notifying objects, so a failed
 * notification can be resumed independently. */
import { DateTime, Effect, Context } from "effect";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { Catalog } from "../domain/Plan.ts";
import {
  customerKey,
  effective,
  period,
  reconcile,
  threshold,
} from "../domain/Subscription.ts";
import { Terms } from "../domain/Terms.ts";
import type { SubscriptionRepository } from "./SubscriptionRepository.ts";
import type { BillingLedger } from "./BillingLedger.ts";
import { PaymentFailure, type PaymentProvider } from "./PaymentProvider.ts";

export class BillingMail extends Context.Service<
  BillingMail,
  {
    readonly send: (
      email: string,
      subject: string,
      body: string,
    ) => Effect.Effect<void, PaymentFailure>;
  }
>()("@durablehooks/billing/BillingMail") {}

export const collect = <E, R>(options: {
  repo: SubscriptionRepository["Service"];
  ledger: BillingLedger["Service"];
  provider: PaymentProvider["Service"] | undefined;
  catalog: Catalog;
  mail: BillingMail["Service"] | undefined;
  tell: (
    environment: EnvironmentId,
    terms: Terms,
    at: DateTime.Utc,
    scope: { revision: number; periodStart: number },
  ) => Effect.Effect<void, E, R>;
}) =>
  Effect.fn("Collection.run")(function* (workspace: string) {
    const { repo, ledger, provider, catalog, mail } = options;
    const at = yield* DateTime.now;
    const now = DateTime.toEpochMillis(at);
    const before = yield* repo.read(workspace);
    const old = before.details;
    const previous = old.subscription;
    if (previous) yield* ledger.remember(workspace, previous);
    if (old.customer && !provider)
      return yield* new PaymentFailure({ operation: "provider missing" });
    const { subscription: sub, endedAt } =
      old.customer && provider
        ? yield* provider.current(
            old.customer,
            customerKey(workspace, old),
            previous?.id,
          )
        : { subscription: null, endedAt: null };
    const state = reconcile(old, sub, now, endedAt);
    const changed =
      before.revision < 0 || JSON.stringify(old) !== JSON.stringify(state);
    if (changed && !(yield* repo.save(before, state, now)))
      return yield* new PaymentFailure({ operation: "concurrent update" });
    const decidedAt = yield* DateTime.now;
    const account = yield* repo.read(workspace);
    if (account.revision !== before.revision + Number(changed))
      return yield* new PaymentFailure({ operation: "newer plan" });
    const plan = effective(state, catalog, now);
    const window = period(state, now);
    const used = yield* ledger.usage(workspace, window);
    if (account.pending) {
      const terms = Terms.of(plan, window, used);
      yield* Effect.forEach(
        yield* repo.environments(workspace),
        (id) =>
          options.tell(id, terms, decidedAt, {
            revision: account.revision,
            periodStart: DateTime.toEpochMillis(window.start),
          }),
        { concurrency: 5, discard: true },
      );
      yield* repo.pushed(account);
    }
    if (sub) yield* ledger.remember(workspace, sub);
    for (const w of yield* ledger.windows(workspace, now)) {
      if (w.subscription === sub?.id) yield* ledger.reserve(w, now);
      else if (
        w.closed === null &&
        (w.subscription === previous?.id || w.end <= now)
      )
        yield* ledger.close(
          w,
          w.subscription === previous?.id ? (endedAt ?? now) : now,
        );
    }
    if (sub && provider && old.customer) {
      for (const row of yield* ledger.pending(workspace, sub.id)) {
        yield* provider.push(old.customer, row.id, row.plan, row.quantity);
        yield* ledger.sent(row.id, now);
      }
    }
    const level = threshold(used.billable, plan.allowance);
    if (level && mail) {
      for (const owner of yield* repo.owners(workspace)) {
        const key = [
          workspace,
          DateTime.toEpochMillis(window.start),
          plan.name,
          owner.userId,
        ].join(":");
        if (level === 100) yield* ledger.mailed(key + ":80", now);
        if (!(yield* ledger.claimMail(key + ":" + level, now))) continue;
        const rate = plan.overageCentsPer100k;
        const text =
          rate === null
            ? "Free refuses webhooks at 110% until the next period."
            : state.grant
              ? "This grant has no overage charges."
              : "Extra deliveries cost $" +
                rate / 100 +
                " per 100,000, billed proportionally.";
        yield* mail.send(
          owner.email,
          "Durablehooks usage reached " + level + "%",
          "Workspace " +
            workspace +
            " used " +
            used.billable +
            " of " +
            plan.allowance +
            " billable deliveries. " +
            text,
        );
        yield* ledger.mailed(key + ":" + level, now);
      }
    }
    yield* repo.finish(workspace, now);
  });
