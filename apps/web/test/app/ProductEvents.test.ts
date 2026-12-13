/** Check the complete public event shape, including what cannot be copied into it. */
import { expect, test } from "bun:test";
import { milestone, sitePage } from "../../src/ProductEvents.ts";

test("only declared outcomes count as product milestones", () => {
  expect(milestone("inbox/Claim", "Kept")).toBe("inbox kept");
  expect(milestone("inbox/Claim", "Failed")).toBeUndefined();
  expect(
    milestone("deliveries/ReplayDelivery", "SucceededReplayDelivery"),
  ).toBe("delivery replay requested");
  expect(milestone("routing/SetupProvider", "Redirecting")).toBe(
    "provider approval started",
  );
  expect(milestone("usage/ManageBilling", "CheckoutOpened")).toBe(
    "checkout opened",
  );
  expect(milestone("usage/ManageBilling", "Failed")).toBe(
    "billing action failed",
  );
  expect(milestone("session/ConfirmEmail", "silent")).toBe("email confirmed");
  expect(milestone("private", "dh_live_secret")).toBeUndefined();
});
test("no unknown path or free text enters a site event", () => {
  expect(sitePage("/docs/any-provider")).toBe("docs");
  expect(sitePage("/app/invitations/private")).toBeUndefined();
  expect(sitePage("/try/private")).toBeUndefined();
  expect(sitePage("/inbox")).toBe("inbox");
});
