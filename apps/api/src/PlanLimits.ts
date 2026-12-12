/**
 * A workspace held to its plan's limits before what it adds is made
 * (docs/billing.md, "The limits at the API"): where the billing context's
 * rule (`Limits.ts`) meets tenancy's counts (`WorkspaceSizes`), as
 * `EnvironmentLive.ts` is where routing meets delivery. Contexts never
 * import each other, so this Worker joins them.
 *
 * Each check is asked after `Access` has said the caller may do the thing
 * at all, so a stranger is refused as one and learns nothing of the plan;
 * and before the use case runs, so nothing is made. Only adding is
 * refused: a workspace already past a limit keeps what it has.
 *
 * With billing off (the default, and always with sign-in off) every check
 * passes and nothing is read.
 */
import { PlanLimitReached } from "@durablehooks/api/Billing";
import type { Plans } from "@durablehooks/billing/application/Plans";
import * as Limits from "@durablehooks/billing/domain/Limits";
import type { Checks, Refused } from "./Checks.ts";
import type { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import type { WorkspaceSizes } from "@durablehooks/tenancy/application/WorkspaceSizes";
import type { UserId } from "@durablehooks/tenancy/domain/UserId";
import type { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { DateTime, Effect, Option } from "effect";

/** A refusal as the API answers it. */
const refuse = (
  found: Option.Option<Limits.LimitReached>,
): Effect.Effect<void, PlanLimitReached> =>
  Option.match(found, {
    onNone: () => Effect.void,
    onSome: (reached) =>
      Effect.fail(
        new PlanLimitReached({
          limit: reached.limit,
          plan: reached.plan,
          allowed: reached.allowed,
          message: reached.message,
        }),
      ),
  });

export const make = (options: {
  readonly enabled: boolean;
  readonly plans: Plans["Service"];
  readonly sizes: WorkspaceSizes["Service"];
}) => {
  const { enabled, plans, sizes } = options;
  /** Runs a check only with billing on. */
  const held = <A extends ReadonlyArray<unknown>>(
    name: string,
    check: (...args: A) => Effect.Effect<void, Refused>,
  ) =>
    Effect.fn(`PlanLimits.${name}`)(function* (...args: A) {
      yield* Effect.annotateCurrentSpan(
        "durablehooks.billing.enabled",
        enabled,
      );
      if (!enabled) {
        return;
      }
      yield* check(...args);
    });

  return {
    enabled,
    checkWorkspace: enabled,
    workspace: held("workspace", (userId: UserId) =>
      Effect.gen(function* () {
        const owned = yield* sizes.ownedBy(userId);
        const onPlans =
          owned.length === 0 ? new Map() : yield* plans.ofMany(owned);
        yield* refuse(Limits.workspace([...onPlans.values()]));
      }),
    ),
    environment: held("environment", (workspaceId: WorkspaceId) =>
      Effect.gen(function* () {
        const plan = yield* plans.of(workspaceId);
        if (plan.environments === null) {
          return;
        }
        yield* refuse(
          Limits.environment(
            plan,
            yield* sizes.sharedEnvironments(workspaceId),
          ),
        );
      }),
    ),
    invitation: held("invitation", (workspaceId: WorkspaceId, email: string) =>
      Effect.gen(function* () {
        const plan = yield* plans.of(workspaceId);
        if (plan.members === null) {
          return;
        }
        yield* refuse(
          Limits.invitation(
            plan,
            yield* sizes.seats(workspaceId, yield* DateTime.now, email),
          ),
        );
      }),
    ),
    acceptance: held("acceptance", (workspaceId: WorkspaceId) =>
      Effect.gen(function* () {
        const plan = yield* plans.of(workspaceId);
        if (plan.members === null) {
          return;
        }
        const { members } = yield* sizes.seats(
          workspaceId,
          yield* DateTime.now,
        );
        yield* refuse(Limits.acceptance(plan, members));
      }),
    ),
    routing: held(
      "routing",
      (workspaceId: WorkspaceId, definition: RoutingDefinition) =>
        Effect.gen(function* () {
          const given = Object.entries(definition.destinations).map(
            ([name, destination]) => ({ name, retries: destination.retries }),
          );
          // Most routing says nothing of retries: no plan is asked for it.
          if (given.every((destination) => destination.retries === undefined)) {
            return;
          }
          yield* refuse(Limits.retries(yield* plans.of(workspaceId), given));
        }),
    ),
  } satisfies Checks;
};
