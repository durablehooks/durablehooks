import { it } from "@durablehooks/testing/it";
import { PlanUsage } from "@durablehooks/api/Billing";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { Effect } from "effect";
import {
  ManageBilling,
  PaymentSectionNoDeps,
} from "../../src/app/pages/settings/PaymentSection.ts";
import { workspace, planUsage } from "./fixtures.ts";

it.effect("the owner reviews the rate before leaving for checkout", () =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(PaymentSectionNoDeps, {
      workspaceId: workspace().id,
      usage: new PlanUsage({
        ...planUsage(),
        payment: {
          options: [
            { name: "pro", monthlyCents: 2900, allowance: 250000, rate: 800 },
          ],
          status: "free",
          manage: true,
          graceUntil: null,
          grantUntil: null,
          next: null,
        },
      }),
    });
    const button = (name: string) => HtmlLocator.role("button", { name });
    s.click(button("Pro · $29/month")).expectNone();
    s.expect(
      Locator.text(
        "Pro includes 250,000 deliveries each month. Extra deliveries cost $8 per 100,000, billed proportionally.",
      ),
    ).toExist();
    s.click(button("Cancel")).expectNone();
    s.expect(button("Continue to Polar")).toBeAbsent();
    s.click(button("Pro · $29/month")).expectNone();
    s.click(button("Continue to Polar")).expectExact(ManageBilling);
    s.resolve(ManageBilling, { _tag: "CheckoutOpened" });
  }),
);

it.effect(
  "only a resumable reservation offers the original plan and never a second plan",
  () =>
    Effect.gen(function* () {
      for (const resume of [true, false]) {
        const s = yield* HtmlScene.make(PaymentSectionNoDeps, {
          workspaceId: workspace().id,
          usage: new PlanUsage({
            ...planUsage(),
            payment: {
              options: [
                {
                  name: "pro",
                  monthlyCents: 2900,
                  allowance: 250000,
                  rate: 800,
                },
                {
                  name: "scale",
                  monthlyCents: 24900,
                  allowance: 3000000,
                  rate: 600,
                },
              ],
              status: "pending",
              manage: true,
              graceUntil: null,
              grantUntil: null,
              next: null,
              ...(resume ? { resume: "pro" as const } : {}),
            },
          }),
        });
        const button = (name: string) => HtmlLocator.role("button", { name });
        s.expect(button("Scale · $249/month")).toBeAbsent();
        s.expect(button("Pro · $29/month")).toBeAbsent();
        if (resume) {
          s.click(button("Resume Pro checkout")).expectNone();
          s.click(button("Continue to Polar")).expectExact(ManageBilling);
          s.resolve(ManageBilling, { _tag: "CheckoutOpened" });
        } else s.expect(button("Resume Pro checkout")).toBeAbsent();
      }
    }),
);
