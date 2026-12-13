import { BillingConflict } from "@durablehooks/api/Billing";
import type { PaymentProvider } from "@durablehooks/billing/application/PaymentProvider";
import type { SubscriptionRepository } from "@durablehooks/billing/application/SubscriptionRepository";
import {
  customerKey,
  reconcile,
  type Paid,
} from "@durablehooks/billing/domain/Subscription";
import type { Principal } from "@durablehooks/tenancy/domain/Principal";
import { Forbidden } from "@durablehooks/tenancy/application/Access";
import { Clock, Effect } from "effect";
import { serviceUnavailable } from "./Unavailable.ts";

const conflict = (message: string) => new BillingConflict({ message });
export const make = (
  repo: SubscriptionRepository["Service"],
  provider: PaymentProvider["Service"] | undefined,
  origin: string | undefined,
) => {
  const owner = Effect.fn("Payments.owner")(function* (
    workspace: string,
    principal: Principal,
  ) {
    const denied = new Forbidden({
      message: "A confirmed workspace owner is required.",
    });
    if (principal._tag !== "SignedInUser" || !provider || !origin)
      return yield* denied;
    const person = (yield* repo.owners(workspace)).find(
      (x) => x.userId === principal.userId,
    );
    if (!person) return yield* denied;
    const account = yield* repo.read(workspace);
    if (account.details.payer && account.details.payer !== person.userId)
      return yield* new Forbidden({
        message:
          "Only the workspace's billing owner can manage this subscription.",
      });
    return { person, account, polar: provider, web: origin };
  });
  return {
    checkout: Effect.fn("Payments.checkout")(
      function* (id: string, principal: Principal, plan: Paid) {
        const { person, account, polar, web } = yield* owner(id, principal);
        const now = yield* Clock.currentTimeMillis;
        const d = reconcile(account.details, account.details.subscription, now);
        if (
          !d.subscription &&
          !d.grant &&
          d.checkoutUntil > now &&
          d.checkout?.plan === plan &&
          d.customer &&
          d.payer === person.userId
        ) {
          if (
            (yield* polar.current(d.customer, customerKey(id, d))).subscription
          )
            return yield* conflict(
              "A subscription already exists. Refresh Usage.",
            );
          const session = yield* polar.checkout(
            d.customer,
            plan,
            web,
            d.checkout.id,
          );
          return { url: session.url };
        }
        if (d.subscription || d.grant || d.checkoutUntil > now)
          return yield* conflict("A plan or checkout is already in progress.");
        // Claim the payer before creating a team. A lost provider response
        // must leave retries with the owner whose membership was created.
        let claimed = account;
        if (!d.payer) {
          if (!(yield* repo.save(account, { ...d, payer: person.userId }, now)))
            return yield* conflict("Billing changed. Refresh Usage.");
          claimed = yield* repo.read(id);
          if (
            claimed.revision !== account.revision + 1 ||
            claimed.details.payer !== person.userId
          )
            return yield* conflict("Billing changed. Refresh Usage.");
        }
        const customer =
          d.customer ??
          (yield* polar.customer(
            customerKey(id, d),
            person.email,
            person.userId,
          ));
        if ((yield* polar.current(customer, customerKey(id, d))).subscription)
          return yield* conflict(
            "A subscription already exists. Refresh Usage.",
          );
        // Reserve before making a payment link. A timeout may still have created
        // a usable link. Polar sessions expire after 24 hours.
        if (
          !(yield* repo.save(
            claimed,
            {
              ...d,
              customer,
              payer: person.userId,
              checkout: null,
              checkoutUntil: now + 86460000,
            },
            now,
          ))
        )
          return yield* conflict("Billing changed. Refresh Usage.");
        const session = yield* polar.checkout(customer, plan, web);
        // Only attach the opaque ID to our reservation. A webhook may have won the race.
        // The checkout already exists. Losing the optional resume ID must
        // neither hide its URL nor release the duplicate-checkout lock.
        yield* Effect.gen(function* () {
          const reserved = yield* repo.read(id);
          if (
            reserved.revision === claimed.revision + 1 &&
            reserved.details.checkoutUntil === now + 86460000
          )
            yield* repo.save(
              reserved,
              { ...reserved.details, checkout: { id: session.id, plan } },
              now,
            );
        }).pipe(
          Effect.catchTag("PersistenceError", () =>
            Effect.logWarning("Could not store Polar checkout for resume"),
          ),
        );
        return { url: session.url };
      },
      Effect.catchTag("PaymentFailure", (e) =>
        Effect.logWarning("Polar operation failed", e.operation).pipe(
          Effect.andThen(Effect.fail(serviceUnavailable())),
        ),
      ),
    ),
    portal: Effect.fn("Payments.portal")(
      function* (id: string, principal: Principal) {
        const { person, account, polar, web } = yield* owner(id, principal);
        if (!account.details.customer)
          return yield* conflict("This workspace has no billing account.");
        return {
          url: yield* polar.portal(
            customerKey(id, account.details),
            person.userId,
            web,
          ),
        };
      },
      Effect.catchTag("PaymentFailure", (e) =>
        Effect.logWarning("Polar operation failed", e.operation).pipe(
          Effect.andThen(Effect.fail(serviceUnavailable())),
        ),
      ),
    ),
    change: Effect.fn("Payments.change")(
      function* (id: string, principal: Principal, plan: Paid) {
        const { account, polar } = yield* owner(id, principal);
        const d = account.details;
        if (!d.subscription || !d.customer)
          return yield* conflict("No subscription to change.");
        const { subscription: live } = yield* polar.current(
          d.customer,
          customerKey(id, d),
          d.subscription.id,
        );
        if (
          !live ||
          live.status !== "active" ||
          live.id !== d.subscription.id ||
          live.plan === plan ||
          live.cancel ||
          live.next
        )
          return yield* conflict(
            "This plan change is unavailable. Refresh Usage.",
          );
        yield* polar.change(live, plan);
        return { accepted: true };
      },
      Effect.catchTag("PaymentFailure", (e) =>
        Effect.logWarning("Polar operation failed", e.operation).pipe(
          Effect.andThen(Effect.fail(serviceUnavailable())),
        ),
      ),
    ),
  };
};
