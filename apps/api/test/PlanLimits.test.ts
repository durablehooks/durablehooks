/**
 * A workspace held to its plan before something is added: refused with
 * `PlanLimitReached` at the plan's number, never below it, never on a
 * plan without the limit, and nothing read at all with billing off. The
 * counts are given as tenancy would answer them; what a plan allows is
 * the billing context's.
 */
import { describe, expect } from "bun:test";
import type { Plans } from "@durablehooks/billing/application/Plans";
import * as Plan from "@durablehooks/billing/domain/Plan";
import { it } from "@durablehooks/testing/it";
import type { WorkspaceSizes } from "@durablehooks/tenancy/application/WorkspaceSizes";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Effect, Schema } from "effect";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import type { Refused } from "../src/Checks.ts";
import * as PlanLimits from "../src/PlanLimits.ts";

const free = WorkspaceId.make("org_free");
const pro = WorkspaceId.make("org_pro");
const mara = UserId.make("user_mara");

/** What the directory holds, and what each read was asked. */
const world = (sized: {
  readonly environments?: number;
  readonly members?: number;
  readonly pending?: number;
  readonly owned?: ReadonlyArray<WorkspaceId>;
}) => {
  const asked: Array<string> = [];
  const planOf = (workspaceId: string) =>
    workspaceId === pro ? Plan.pro : Plan.free;
  const plans: Plans["Service"] = {
    of: (workspaceId) => {
      asked.push(`plan ${workspaceId}`);
      return Effect.succeed(planOf(workspaceId));
    },
    ofMany: (workspaceIds) => {
      asked.push(`plans ${workspaceIds.join(",")}`);
      return Effect.succeed(
        new Map(workspaceIds.map((id) => [id, planOf(id)])),
      );
    },
  };
  const sizes: WorkspaceSizes["Service"] = {
    sharedEnvironments: (workspaceId) => {
      asked.push(`environments ${workspaceId}`);
      return Effect.succeed(sized.environments ?? 0);
    },
    seats: (workspaceId, _now, except) => {
      asked.push(`seats ${workspaceId} except ${except ?? "none"}`);
      return Effect.succeed({
        members: sized.members ?? 1,
        pending: sized.pending ?? 0,
      });
    },
    ownedBy: (userId) => {
      asked.push(`owned ${userId}`);
      return Effect.succeed(sized.owned ?? []);
    },
  };
  return {
    asked,
    limits: (enabled = true) => PlanLimits.make({ enabled, plans, sizes }),
  };
};

/** How a check ended: `ok`, or the refusal's limit and number. */
const outcome = (check: Effect.Effect<void, Refused>) =>
  check.pipe(
    Effect.map(() => "ok"),
    Effect.catchTag("PlanLimitReached", (refused) =>
      Effect.succeed(`${refused.limit} ${refused.plan} ${refused.allowed}`),
    ),
  );

const routing = (retries: Record<string, number | undefined>) =>
  Schema.decodeUnknownSync(RoutingDefinition)({
    destinations: Object.fromEntries(
      Object.entries(retries).map(([name, count]) => [
        name,
        {
          url: `https://${name}.example.com/hooks`,
          ...(count === undefined ? {} : { retries: count }),
        },
      ]),
    ),
    connections: [],
  });

describe("PlanLimits", () => {
  it.effect("a third environment on Free is refused; on Pro it is not", () =>
    Effect.gen(function* () {
      const two = world({ environments: 2 });
      const one = world({ environments: 1 });

      expect(yield* outcome(two.limits().environment(free))).toBe(
        "environments free 2",
      );
      expect(yield* outcome(one.limits().environment(free))).toBe("ok");
      expect(yield* outcome(two.limits().environment(pro))).toBe("ok");
    }),
  );

  it.effect(
    "an invitation counts members and pending ones, but the one it replaces",
    () =>
      Effect.gen(function* () {
        const full = world({ members: 2, pending: 1 });
        const room = world({ members: 2, pending: 0 });

        expect(
          yield* outcome(full.limits().invitation(free, "nia@example.test")),
        ).toBe("members free 3");
        expect(full.asked).toContain("seats org_free except nia@example.test");
        expect(
          yield* outcome(room.limits().invitation(free, "nia@example.test")),
        ).toBe("ok");
        expect(
          yield* outcome(full.limits().invitation(pro, "nia@example.test")),
        ).toBe("ok");
      }),
  );

  it.effect(
    "accepting into a workspace that filled meanwhile is refused; pending invitations are not counted",
    () =>
      Effect.gen(function* () {
        expect(
          yield* outcome(
            world({ members: 3, pending: 0 }).limits().acceptance(free),
          ),
        ).toBe("members free 3");
        expect(
          yield* outcome(
            world({ members: 2, pending: 5 }).limits().acceptance(free),
          ),
        ).toBe("ok");
      }),
  );

  it.effect(
    "a third Free workspace is refused; a paid one is not counted",
    () =>
      Effect.gen(function* () {
        expect(
          yield* outcome(
            world({ owned: [free, WorkspaceId.make("org_free2")] })
              .limits()
              .workspace(mara),
          ),
        ).toBe("workspaces free 2");
        expect(
          yield* outcome(
            world({ owned: [free, pro] })
              .limits()
              .workspace(mara),
          ),
        ).toBe("ok");
        const none = world({ owned: [] });
        expect(yield* outcome(none.limits().workspace(mara))).toBe("ok");
        // Nobody's plans are asked for a person who owns nothing.
        expect(none.asked).toEqual(["owned user_mara"]);
      }),
  );

  it.effect(
    "retries past Free's 9 are refused at apply; routing that says none asks no plan",
    () =>
      Effect.gen(function* () {
        const plain = world({});

        expect(
          yield* outcome(
            plain.limits().routing(free, routing({ app: 9, audit: 10 })),
          ),
        ).toBe("retries free 9");
        expect(
          yield* outcome(plain.limits().routing(pro, routing({ audit: 20 }))),
        ).toBe("ok");
        const quiet = world({});
        expect(
          yield* outcome(
            quiet.limits().routing(free, routing({ app: undefined })),
          ),
        ).toBe("ok");
        expect(quiet.asked).toEqual([]);
      }),
  );

  it.effect("with billing off, nothing is refused and nothing is read", () =>
    Effect.gen(function* () {
      const full = world({
        environments: 9,
        members: 9,
        pending: 9,
        owned: [free, free],
      });
      const limits = full.limits(false);

      expect([
        yield* outcome(limits.environment(free)),
        yield* outcome(limits.invitation(free, "nia@example.test")),
        yield* outcome(limits.acceptance(free)),
        yield* outcome(limits.workspace(mara)),
        yield* outcome(limits.routing(free, routing({ app: 20 }))),
      ]).toEqual(["ok", "ok", "ok", "ok", "ok"]);
      expect(full.asked).toEqual([]);
    }),
  );
});
