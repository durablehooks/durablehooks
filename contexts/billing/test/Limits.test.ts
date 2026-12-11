/**
 * What a plan allows a workspace to add: refused at the plan's number and
 * past it, never below it, never on a plan without the limit, and said
 * with the plan's number.
 */
import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import * as Limits from "../src/domain/Limits.ts";
import * as Plan from "../src/domain/Plan.ts";

const reached = (refusal: Option.Option<Limits.LimitReached>) =>
  Option.map(refusal, ({ limit, plan, allowed, message }) => ({
    limit,
    plan,
    allowed,
    message,
  }));

describe("Limits", () => {
  test("a third environment on Free is refused; a second is not; a paid plan never", () => {
    expect(Limits.environment(Plan.free, 0)).toEqual(Option.none());
    expect(Limits.environment(Plan.free, 1)).toEqual(Option.none());
    expect(reached(Limits.environment(Plan.free, 2))).toEqual(
      Option.some({
        limit: "environments",
        plan: "free",
        allowed: 2,
        message:
          "Free includes 2 environments. Upgrade the plan to add another.",
      }),
    );
    // Already past it, as a workspace that moved down would be.
    expect(Option.isSome(Limits.environment(Plan.free, 5))).toBe(true);
    expect(Limits.environment(Plan.pro, 500)).toEqual(Option.none());
  });

  test("an invitation counts members and pending invitations together", () => {
    expect(Limits.invitation(Plan.free, { members: 1, pending: 1 })).toEqual(
      Option.none(),
    );
    expect(
      reached(Limits.invitation(Plan.free, { members: 2, pending: 1 })),
    ).toEqual(
      Option.some({
        limit: "members",
        plan: "free",
        allowed: 3,
        message:
          "Free includes 3 members, pending invitations counted. Revoke an invitation, or upgrade the plan.",
      }),
    );
    expect(
      Option.isSome(Limits.invitation(Plan.free, { members: 3, pending: 0 })),
    ).toBe(true);
    expect(Limits.invitation(Plan.scale, { members: 40, pending: 10 })).toEqual(
      Option.none(),
    );
  });

  test("accepting counts the members alone", () => {
    expect(Limits.acceptance(Plan.free, 2)).toEqual(Option.none());
    expect(reached(Limits.acceptance(Plan.free, 3))).toEqual(
      Option.some({
        limit: "members",
        plan: "free",
        allowed: 3,
        message:
          "This workspace has the 3 members Free includes. Ask an owner to upgrade the plan.",
      }),
    );
    expect(Limits.acceptance(Plan.pro, 3)).toEqual(Option.none());
  });

  test("a person owns two Free workspaces; paid ones are not counted", () => {
    expect(Limits.workspace([])).toEqual(Option.none());
    expect(Limits.workspace([Plan.free])).toEqual(Option.none());
    expect(Limits.workspace([Plan.free, Plan.pro, Plan.scale])).toEqual(
      Option.none(),
    );
    expect(reached(Limits.workspace([Plan.free, Plan.pro, Plan.free]))).toEqual(
      Option.some({
        limit: "workspaces",
        plan: "free",
        allowed: 2,
        message:
          "Free includes 2 workspaces a person owns. Upgrade one to create another.",
      }),
    );
  });

  test("retries past the plan's are refused, naming the first destination given them", () => {
    const routing = [
      { name: "app" },
      { name: "billing", retries: 9 },
      { name: "audit", retries: 10 },
      { name: "slow", retries: 20 },
    ];

    expect(reached(Limits.retries(Plan.free, routing))).toEqual(
      Option.some({
        limit: "retries",
        plan: "free",
        allowed: 9,
        message:
          "Free allows 9 retries a destination, and audit has 10. Give it 9 or fewer, or upgrade the plan.",
      }),
    );
    expect(Limits.retries(Plan.free, routing.slice(0, 2))).toEqual(
      Option.none(),
    );
    expect(Limits.retries(Plan.pro, routing)).toEqual(Option.none());
    expect(Limits.retries(Plan.free, [])).toEqual(Option.none());
  });
});
