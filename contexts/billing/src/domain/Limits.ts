/**
 * Whether adding something takes a workspace past what its plan allows
 * (docs/billing.md, "The limits at the API"), and what is said when it
 * does. Pure: whoever asks has counted what there is (the API Worker,
 * from the directory), and asks only before adding, so a workspace
 * already past a limit keeps what it has and is refused only more.
 *
 * - **Environments**: a new one where there are already as many as the
 *   plan includes, a member's local environment not counted.
 * - **Members**: an invitation where members and pending invitations
 *   already make as many as the plan includes; and accepting one where
 *   the members alone already do, so a workspace that filled meanwhile is
 *   not taken past it.
 * - **Workspaces**: a person owns at most `freeWorkspacesPerPerson` Free
 *   ones; a paid one is not counted.
 * - **Retries**: routing that gives a destination more than the plan's
 *   `maxRetries`.
 *
 * Each refusal names the limit, the plan and its number, with a message in
 * the API's voice: what happened, then what to do.
 */
import { Option, Schema } from "effect";
import { freeWorkspacesPerPerson, type Plan, PlanName } from "./Plan.ts";

/** Which of a plan's limits was reached. */
export const Limit = Schema.Literals([
  "environments",
  "members",
  "workspaces",
  "retries",
]);
export type Limit = typeof Limit.Type;

/** A plan's name as a person reads it. */
export const titleOf = (name: PlanName): string => {
  switch (name) {
    case "free":
      return "Free";
    case "pro":
      return "Pro";
    case "scale":
      return "Scale";
  }
};

/** Adding this would take the workspace past its plan's `limit`. */
export class LimitReached extends Schema.Class<LimitReached>(
  "@durablehooks/billing/LimitReached",
)({
  limit: Limit,
  plan: PlanName,
  /** The plan's number for the limit. */
  allowed: Schema.Int,
  message: Schema.String,
}) {}

/** A new environment, where the workspace has `existing`, local ones not counted. */
export const environment = (
  plan: Plan,
  existing: number,
): Option.Option<LimitReached> =>
  plan.environments === null || existing < plan.environments
    ? Option.none()
    : Option.some(
        new LimitReached({
          limit: "environments",
          plan: plan.name,
          allowed: plan.environments,
          message: `${titleOf(plan.name)} includes ${plan.environments} environments. Upgrade the plan to add another.`,
        }),
      );

/**
 * A new invitation, where the workspace has `members` and `pending`
 * invitations (not counting one this would replace).
 */
export const invitation = (
  plan: Plan,
  seats: { readonly members: number; readonly pending: number },
): Option.Option<LimitReached> =>
  plan.members === null || seats.members + seats.pending < plan.members
    ? Option.none()
    : Option.some(
        new LimitReached({
          limit: "members",
          plan: plan.name,
          allowed: plan.members,
          message: `${titleOf(plan.name)} includes ${plan.members} members, pending invitations counted. Revoke an invitation, or upgrade the plan.`,
        }),
      );

/** Accepting an invitation, where the workspace has `members`. */
export const acceptance = (
  plan: Plan,
  members: number,
): Option.Option<LimitReached> =>
  plan.members === null || members < plan.members
    ? Option.none()
    : Option.some(
        new LimitReached({
          limit: "members",
          plan: plan.name,
          allowed: plan.members,
          message: `This workspace has the ${plan.members} members ${titleOf(plan.name)} includes. Ask an owner to upgrade the plan.`,
        }),
      );

/**
 * A new workspace, by a person who owns workspaces on these plans
 * already. Only the Free ones count.
 */
export const workspace = (
  owned: ReadonlyArray<Plan>,
): Option.Option<LimitReached> =>
  owned.filter((plan) => plan.name === "free").length < freeWorkspacesPerPerson
    ? Option.none()
    : Option.some(
        new LimitReached({
          limit: "workspaces",
          plan: "free",
          allowed: freeWorkspacesPerPerson,
          message: `${titleOf("free")} includes ${freeWorkspacesPerPerson} workspaces a person owns. Upgrade one to create another.`,
        }),
      );

/**
 * Routing's destinations, each with the retries it says (absent: the
 * schedule's, which no plan is below): the first given more than the
 * plan allows.
 */
export const retries = (
  plan: Plan,
  destinations: ReadonlyArray<{
    readonly name: string;
    readonly retries?: number | undefined;
  }>,
): Option.Option<LimitReached> =>
  Option.map(
    Option.fromUndefinedOr(
      destinations.find(
        (destination) =>
          destination.retries !== undefined &&
          destination.retries > plan.maxRetries,
      ),
    ),
    (destination) =>
      new LimitReached({
        limit: "retries",
        plan: plan.name,
        allowed: plan.maxRetries,
        message: `${titleOf(plan.name)} allows ${plan.maxRetries} retries a destination, and ${destination.name} has ${destination.retries}. Give it ${plan.maxRetries} or fewer, or upgrade the plan.`,
      }),
  );
