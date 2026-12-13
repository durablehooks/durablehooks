/** Single-workspace API. The unique organization slug serializes concurrent
 * creates. Only the typed API can create it or set its slug. */
import { Api, CurrentPrincipal } from "@durablehooks/api/Api";
import { BillingOff, PlanLimitReached } from "@durablehooks/api/Billing";
import type { ControlDatabase } from "@durablehooks/d1/ControlDatabase";
import * as SingleWorkspace from "@durablehooks/d1/SingleWorkspace";
import type { Organizations } from "@durablehooks/d1/WorkspaceRepositoryD1";
import type { UserId } from "@durablehooks/tenancy/domain/UserId";
import { OperatorList } from "@durablehooks/tenancy/application/OperatorList";
import { Operators } from "@durablehooks/tenancy/application/Operators";
import { Forbidden } from "@durablehooks/tenancy/application/Access";
import { Environments } from "@durablehooks/tenancy/application/Environments";
import { Effect, Layer, Option } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import type { Checks } from "./Checks.ts";
import { unavailable } from "./Unavailable.ts";

export const closure = (_db: ControlDatabase["Service"]) =>
  Effect.succeed(false);
export const disabledPaths = ["/organization/create", "/organization/update"];
export const organizations = (_plugin: Organizations) => SingleWorkspace.bind;

export const limitsFor = (
  db: ControlDatabase["Service"],
  list: OperatorList["Service"],
): Effect.Effect<Checks> =>
  Effect.gen(function* () {
    const operators = yield* Effect.provide(
      Operators,
      Operators.layer.pipe(Layer.provide(Layer.succeed(OperatorList, list))),
    );
    return {
      enabled: false,
      checkWorkspace: true,
      workspace: Effect.fn("SingleWorkspace.create")(function* (id: UserId) {
        if (yield* SingleWorkspace.occupied(db))
          return yield* new PlanLimitReached({
            limit: "workspaces",
            plan: "free",
            allowed: 1,
            message:
              "This installation already has a workspace. Ask a member for an invitation.",
          });
        const email = yield* SingleWorkspace.verifiedEmail(db, id);
        if (Option.isNone(email) || !(yield* operators.isOperator(email.value)))
          return yield* new Forbidden({
            message:
              "A verified operator account is required to set up this workspace.",
          });
      }),
      invitation: () => Effect.void,
      acceptance: () => Effect.void,
      environment: () => Effect.void,
      routing: () => Effect.void,
    };
  });

const disabled = () =>
  Effect.fail(new Forbidden({ message: "Billing is disabled." }));
export const api = (
  _db: ControlDatabase["Service"],
  _web: Option.Option<string>,
  _limits: Checks,
  _auth: unknown,
) =>
  Effect.gen(function* () {
    const usageGroup = HttpApiBuilder.group(Api, "usage", (handlers) =>
      Effect.gen(function* () {
        const environments = yield* Environments;
        return handlers
          .handle("closeWorkspace", disabled)
          .handle("checkout", disabled)
          .handle("portal", disabled)
          .handle("change", disabled)
          .handle("workspace", ({ params }) =>
            Effect.gen(function* () {
              const principal = yield* CurrentPrincipal;
              if (principal._tag !== "Anyone")
                yield* environments.ofWorkspaceUsage(
                  principal,
                  params.workspaceId,
                );
              return new BillingOff({ billing: false });
            }).pipe(unavailable),
          );
      }),
    );
    return { usageGroup, webhook: Layer.empty };
  });
