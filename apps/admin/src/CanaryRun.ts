/**
 * How the operator log records a run of the canary: its action's name and
 * what it was done to.
 *
 * The client that asks the canary to run is shared with the notifier
 * (`@durablehooks/api/CanaryClient`), which only reads; the log is this
 * Worker's alone, so what a run is called there is here.
 */
import {
  ActionName,
  type Target,
} from "@durablehooks/tenancy/domain/OperatorAction";

/** The action a run is recorded as in the operator log. */
export const runAction = ActionName.make("canary.run");

/** A target's identifier is at most this long in the log. */
const maxTargetId = 128;

/**
 * What a run is recorded as done to: the canary's scenarios, by the names
 * asked for, once each in the order given; `*` with the label "Every
 * scenario" for a round. A list too long for the log ends in `…`.
 */
export const runTarget = (
  scenarios: ReadonlyArray<string> | undefined,
): Target => {
  const names = [...new Set(scenarios ?? [])];
  if (names.length === 0) {
    return { kind: "canary", id: "*", label: "Every scenario" };
  }
  const joined = names.join(", ");
  return {
    kind: "canary",
    id:
      joined.length <= maxTargetId
        ? joined
        : `${joined.slice(0, maxTargetId - 1)}…`,
  };
};
