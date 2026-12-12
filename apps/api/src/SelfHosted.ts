/** Single-workspace API. The unique organization slug serializes concurrent
 * creates. Only the typed API can create it or set its slug. */
import { Api, CurrentPrincipal } from "@durablehooks/api/Api";
import { BillingOff, PlanLimitReached } from "@durablehooks/api/Billing";
import type { ControlDatabase } from "@durablehooks/d1/ControlDatabase";
import { occupied } from "@durablehooks/d1/SingleWorkspace";
import { Forbidden } from "@durablehooks/tenancy/application/Access";
import { Environments } from "@durablehooks/tenancy/application/Environments";
import { Effect, Layer, type Option } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import type { Checks } from "./Checks.ts";
import { unavailable } from "./Unavailable.ts";

export const disabledPaths = ["/organization/create", "/organization/update"];
export const slug = (_generated: string) => "self-hosted";

export const limitsFor = (
  db: ControlDatabase["Service"],
): Effect.Effect<Checks> =>
  Effect.succeed({
    enabled: false,
    checkWorkspace: true,
    workspace: Effect.fn("SingleWorkspace.create")(function* () {
      if (yield* occupied(db))
        return yield* new PlanLimitReached({
          limit: "workspaces",
          plan: "free",
          allowed: 1,
          message:
            "This installation already has a workspace. Ask a member for an invitation.",
        });
    }),
    invitation: () => Effect.void,
    acceptance: () => Effect.void,
    environment: () => Effect.void,
    routing: () => Effect.void,
  });

const disabled = () =>
  Effect.fail(new Forbidden({ message: "Billing is disabled." }));
export const api = (
  db: ControlDatabase["Service"],
  _web: Option.Option<string>,
) =>
  Effect.gen(function* () {
    const limits = yield* limitsFor(db);
    const usageGroup = HttpApiBuilder.group(Api, "usage", (handlers) =>
      Effect.gen(function* () {
        const environments = yield* Environments;
        return handlers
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
    return { limits, usageGroup, webhook: Layer.empty };
  });
