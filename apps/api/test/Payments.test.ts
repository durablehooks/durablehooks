import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { expect } from "bun:test";
import { Deferred, Effect, Fiber } from "effect";
import { it } from "@durablehooks/testing/it";
import { SignedInUser } from "@durablehooks/tenancy/domain/Principal";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { empty } from "@durablehooks/billing/domain/Subscription";
import type { Account } from "@durablehooks/billing/application/SubscriptionRepository";
import { make } from "../src/Payments.ts";

for (const failure of ["none", "read", "save"] as const)
  it.effect(
    failure === "none"
      ? "another owner cannot take over a checkout while Polar creates the first owner's team"
      : "checkout keeps its link and reservation after an attachment " +
          failure +
          " failure",
    () =>
      Effect.gen(function* () {
        let account: Account = {
          workspace: "ws",
          plan: "free",
          revision: -1,
          details: empty,
          pending: 0,
          checked: 0,
        };
        const creating = yield* Deferred.make<void>();
        const resume = yield* Deferred.make<void>();
        const owners = ["first", "second"].map((id) => ({
          userId: UserId.make(id),
          email: id + "@example.test",
        }));
        let created = false;
        const unavailable = new PersistenceError({
          operation: "attach",
          cause: new Error("unavailable"),
        });
        const payments = make(
          {
            owners: () => Effect.succeed(owners),
            read: () =>
              created && failure === "read"
                ? Effect.fail(unavailable)
                : Effect.sync(() => account),
            save: (prior, details) =>
              created && failure === "save"
                ? Effect.fail(unavailable)
                : Effect.sync(() => {
                    if (prior.revision !== account.revision) return false;
                    account = {
                      ...account,
                      details,
                      revision: prior.revision + 1,
                    };
                    return true;
                  }),
            list: () => Effect.succeed([]),
            environments: () => Effect.succeed([]),
            due: () => Effect.succeed([]),
            finish: () => Effect.void,
            pushed: () => Effect.void,
            receive: () => Effect.succeed(true),
          },
          {
            customer: (_workspace, _email, id) =>
              Effect.gen(function* () {
                if (id === "first") {
                  yield* Deferred.succeed(creating, undefined);
                  yield* Deferred.await(resume);
                }
                return "team";
              }),
            current: () =>
              Effect.succeed({ subscription: null, endedAt: null }),
            checkout: (_customer, _plan, _web, id) =>
              Effect.sync(() => {
                created = true;
                return {
                  id: "session",
                  url:
                    id === "session"
                      ? "https://polar.sh/resumed"
                      : "https://polar.sh/checkout",
                };
              }),
            portal: () => Effect.die("unexpected portal"),
            change: () => Effect.void,
            push: () => Effect.void,
          },
          "https://example.test",
        );
        const checkout = (id: string) =>
          payments.checkout(
            "ws",
            new SignedInUser({ userId: UserId.make(id) }),
            "pro",
          );
        const first = yield* checkout("first").pipe(Effect.forkChild);
        yield* Deferred.await(creating);
        const second = yield* Effect.result(checkout("second"));
        yield* Deferred.succeed(resume, undefined);
        expect(second._tag).toBe("Failure");
        expect((yield* Fiber.join(first)).url).toBe(
          "https://polar.sh/checkout",
        );
        if (failure !== "none") {
          created = false;
          expect((yield* Effect.flip(checkout("first")))._tag).toBe(
            "BillingConflict",
          );
          return;
        }
        expect((yield* checkout("first")).url).toBe("https://polar.sh/resumed");
        expect((yield* Effect.flip(checkout("second")))._tag).toBe("Forbidden");
      }).pipe(Effect.orDie),
  );
