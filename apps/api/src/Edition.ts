/** Hosted workspace provisioning, plan checks and subscription routes. */
import type { Organizations } from "@durablehooks/d1/WorkspaceRepositoryD1";
import type { OperatorList } from "@durablehooks/tenancy/application/OperatorList";
import type { Checks } from "./Checks.ts";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Api, CurrentPrincipal } from "@durablehooks/api/Api";
import { ControlDatabase } from "@durablehooks/d1/ControlDatabase";
import { Access } from "@durablehooks/tenancy/application/Access";
import { Environments } from "@durablehooks/tenancy/application/Environments";
import { RuntimeContext } from "alchemy";
import { Config, Effect, Layer, Option } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { unavailable } from "./Unavailable.ts";
import { Plans } from "@durablehooks/billing/application/Plans";
import * as BillingSettings from "@durablehooks/billing/domain/BillingSettings";
import * as LedgerRepositoryD1 from "@durablehooks/d1/LedgerRepositoryD1";
import { UsageDatabase } from "@durablehooks/d1/UsageDatabase";
import * as UsageDatabaseResource from "@durablehooks/d1/UsageDatabaseResource";
import * as WorkspacePlanRepositoryD1 from "@durablehooks/d1/WorkspacePlanRepositoryD1";
import * as WorkspaceSizesD1 from "@durablehooks/d1/WorkspaceSizesD1";
import { WorkspaceSizes } from "@durablehooks/tenancy/application/WorkspaceSizes";
import { UsageReads } from "@durablehooks/usage/application/UsageReads";
import * as PlanLimits from "./PlanLimits.ts";
import * as Payments from "./Payments.ts";
import * as PolarWebhook from "./PolarWebhook.ts";
import * as Subscriptions from "@durablehooks/d1/Subscriptions";
import * as Polar from "@durablehooks/polar/Polar";
import { BillingQueue } from "@durablehooks/environment/BillingQueueResource";
import * as WorkspaceUsage from "./WorkspaceUsage.ts";

import * as Closure from "@durablehooks/d1/Closure";
import { Forbidden } from "@durablehooks/tenancy/application/Access";
import { BillingConflict } from "@durablehooks/api/Billing";
import { customerKey } from "@durablehooks/billing/domain/Subscription";
import { Clock } from "effect";
import { HttpServerRequest } from "effect/http";
import type { Auth } from "./Auth.ts";
import { serviceUnavailable } from "./Unavailable.ts";
export const closure = Closure.enabled;
export const disabledPaths: string[] = [];
export const organizations = (plugin: Organizations) => Effect.succeed(plugin);

export const limitsFor = (
  db: ControlDatabase["Service"],
  _operators: OperatorList["Service"],
) =>
  Effect.gen(function* () {
    const control = Layer.succeed(ControlDatabase, db);
    // A person's workspaces held to Free's limit on how many they own, with
    // billing on (`PlanLimits.ts`, the API Worker's own rule).
    return PlanLimits.make({
      enabled: yield* BillingSettings.enabled,
      ...(yield* Effect.provide(
        Effect.all({ plans: Plans, sizes: WorkspaceSizes }),
        Layer.mergeAll(
          Plans.layer(yield* BillingSettings.catalog).pipe(
            Layer.provide(WorkspacePlanRepositoryD1.layer),
          ),
          WorkspaceSizesD1.layer,
        ).pipe(Layer.provide(control)),
      )),
    });
  });

export const api = (
  db: ControlDatabase["Service"],
  web: Option.Option<string>,
  limits: Checks,
  auth: Auth["Service"],
) =>
  Effect.gen(function* () {
    const commit = yield* Closure.bind;

    const caller = Effect.service(CurrentPrincipal);
    const catalog = yield* BillingSettings.catalog;
    // The ledger, for what a workspace used; read nowhere else here.
    const usage = yield* UsageDatabaseResource.bind;

    const reads = yield* Effect.provide(
      UsageReads,
      UsageReads.layer.pipe(
        Layer.provide(LedgerRepositoryD1.layer),
        Layer.provide(Layer.succeed(UsageDatabase, usage)),
        Layer.provide(Layer.succeed(ControlDatabase, db)),
      ),
    );
    // What a workspace used in its period, for its members and its keys.
    const subscriptions = Subscriptions.make(db);
    const billing = limits.enabled;
    const config = billing ? yield* Polar.settings : undefined;
    const provider = config ? Polar.make(config) : undefined;
    const signing = config
      ? yield* Config.Redacted("DURABLEHOOKS_POLAR_WEBHOOK_SECRET")
      : undefined;
    const billingQueue = yield* Cloudflare.Queues.WriteQueue(BillingQueue);
    const wake = (id: string) =>
      billingQueue.send(id).pipe(
        Effect.provide(RuntimeContext.phantom),
        Effect.catch(() => Effect.logError("Billing wake-up failed")),
      );
    const webhook = PolarWebhook.route(
      signing,
      config?.organization,
      (receipt, id, now) =>
        subscriptions
          .receive(receipt, id, now)
          .pipe(Effect.flatMap((fresh) => (fresh ? wake(id) : Effect.void))),
    );
    const payments = Payments.make(
      subscriptions,
      provider,
      Option.getOrUndefined(web),
    );
    const usageGroup = HttpApiBuilder.group(Api, "usage", (handlers) =>
      Effect.gen(function* () {
        const read = WorkspaceUsage.make({
          enabled: billing,
          subscriptions,
          catalog,
          payments: provider !== undefined,
          access: yield* Access,
          reads,
          environments: yield* Environments,
        });
        return handlers
          .handle(
            "closeWorkspace",
            ({ params: { workspaceId: id }, payload }) =>
              Effect.gen(function* () {
                const principal = yield* caller;
                const request = yield* HttpServerRequest.HttpServerRequest;
                const denied = new Forbidden({
                  message:
                    "Sign in again from the dashboard as the workspace owner.",
                });
                if (
                  principal._tag !== "SignedInUser" ||
                  request.headers.authorization ||
                  Option.isNone(web) ||
                  request.headers.origin !== web.value
                )
                  return yield* denied;
                if (
                  !(yield* closure(db).pipe(
                    Effect.mapError(() => serviceUnavailable()),
                  ))
                )
                  return yield* new Forbidden({
                    message:
                      "Workspace deletion is unavailable. Contact support.",
                  });
                const session = yield* auth
                  .getSession()
                  .pipe(Effect.mapError(() => serviceUnavailable()));
                const now = yield* Clock.currentTimeMillis;
                if (
                  !session ||
                  session.user.id !== principal.userId ||
                  now - session.session.createdAt.getTime() > 900000
                )
                  return yield* denied;
                if (
                  payload.confirmation !==
                  (payload.account ? "DELETE ACCOUNT" : "DELETE WORKSPACE")
                )
                  return yield* new BillingConflict({
                    message: "Type the confirmation exactly.",
                  });
                if (!(yield* Closure.owns(db, id, principal.userId)))
                  return yield* denied;
                const account = yield* subscriptions.read(id);
                const d = account.details;
                const conflict = new BillingConflict({
                  message:
                    "Check ownership, other memberships, pending invitations and billing before deleting.",
                });
                if (
                  d.subscription ||
                  d.checkoutUntil > now ||
                  account.plan !== "free" ||
                  d.grant
                )
                  return yield* conflict;
                if (
                  d.customer &&
                  (!provider ||
                    (yield* provider
                      .current(d.customer, customerKey(id, d))
                      .pipe(Effect.mapError(() => serviceUnavailable())))
                      .subscription)
                )
                  return yield* conflict;
                if (
                  !(yield* commit(
                    id,
                    principal.userId,
                    payload.account,
                    account.revision,
                  ))
                )
                  return yield* conflict;
                return { accepted: true };
              }).pipe(unavailable),
          )
          .handle("checkout", ({ params, payload }) =>
            Effect.flatMap(caller, (p) =>
              payments.checkout(params.workspaceId, p, payload.plan),
            ).pipe(unavailable),
          )
          .handle("portal", ({ params }) =>
            Effect.flatMap(caller, (p) =>
              payments.portal(params.workspaceId, p),
            ).pipe(unavailable),
          )
          .handle("change", ({ params, payload }) =>
            Effect.flatMap(caller, (p) =>
              payments.change(params.workspaceId, p, payload.plan),
            ).pipe(
              Effect.tap(() => wake(params.workspaceId)),
              unavailable,
            ),
          )
          .handle("workspace", ({ params }) =>
            Effect.flatMap(caller, (principal) =>
              read(principal, params.workspaceId),
            ).pipe(unavailable),
          );
      }),
    );

    return { webhook, usageGroup };
  });
