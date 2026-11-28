/** Values the control plane's tests share: an operator, a time, some rows. */
import { AllowedAddress } from "@durablehooks/tenancy/domain/AllowedAddress";
import { Operator } from "@durablehooks/tenancy/domain/Operator";
import {
  ActionName,
  OperatorAction,
  OperatorActionId,
} from "@durablehooks/tenancy/domain/OperatorAction";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { DateTime } from "effect";

export const now = DateTime.makeUnsafe("2026-11-27T12:00:00Z");

export const operator = new Operator({
  userId: UserId.make("usr_operator"),
  email: "operator@example.test",
});

const ulid = (index: number): string =>
  `01M8E3EC4TV8ZV9Y0EM9DK42${String(index).padStart(2, "0")}`;

export const actionId = (index: number) =>
  OperatorActionId.make(`opa_${ulid(index)}`);

export const entry = (
  index: number,
  overrides: Partial<ConstructorParameters<typeof OperatorAction>[0]> = {},
): OperatorAction =>
  new OperatorAction({
    id: actionId(index),
    at: DateTime.makeUnsafe("2026-11-27T11:57:00Z"),
    operatorUserId: operator.userId,
    operatorEmail: operator.email,
    action: ActionName.make("operator.sign-in"),
    target: null,
    reason: null,
    outcome: "succeeded",
    endedAt: DateTime.makeUnsafe("2026-11-27T11:57:01Z"),
    ...overrides,
  });

export const configured = new AllowedAddress({
  email: "founder@example.test",
  configured: true,
  added: null,
});

export const added = new AllowedAddress({
  email: "mara@example.test",
  configured: false,
  added: { at: DateTime.makeUnsafe("2026-11-27T10:00:00Z"), by: operator },
});

/** On the deployment's list, and added by an operator as well. */
export const both = new AllowedAddress({
  email: "both@example.test",
  configured: true,
  added: { at: DateTime.makeUnsafe("2026-11-26T12:00:00Z"), by: operator },
});
