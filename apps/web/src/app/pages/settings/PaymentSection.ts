/** A hosted session URL goes straight to navigation, never to a message,
 * model, analytics or query cache. */
import { PlanUsage } from "@durablehooks/api/Billing";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Button } from "#ui/button";
import { Section, SectionHeader } from "#ui/page";
import { UsageTag } from "../../queries/tags.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";
import { planTitle } from "../../domain/Usage.ts";

const Choice = Schema.Literals(["pro", "scale", "portal"]);
const Message = UiSchema.TaggedEnum({
  ClickedPlan: { choice: Choice },
  Cancelled: {},
  Confirmed: {},
  PortalOpened: {},
  CheckoutOpened: {},
  ChangeRequested: {},
  Failed: { message: Schema.String },
});
export class ManageBilling extends Command.Service<ManageBilling>()(
  "usage/ManageBilling",
  {
    args: {
      workspaceId: WorkspaceId,
      choice: Choice,
      changing: Schema.Boolean,
    },
    success: Message,
    invalidates: () => [UsageTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ workspaceId, choice, changing }) =>
        Effect.gen(function* () {
          const params = { workspaceId };
          if (choice !== "portal" && changing) {
            yield* api.usage.change({ params, payload: { plan: choice } });
            return Message.ChangeRequested();
          }
          const link =
            choice === "portal"
              ? yield* api.usage.portal({ params })
              : yield* api.usage.checkout({
                  params,
                  payload: { plan: choice },
                });
          globalThis.location.assign(link.url);
          return choice === "portal"
            ? Message.PortalOpened()
            : Message.CheckoutOpened();
        }).pipe(
          Effect.catch((error) =>
            Effect.succeed(
              Message.Failed({ message: Failure.from(error).message }),
            ),
          ),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
export const PaymentSectionNoDeps = Html.component({
  name: "PaymentSection",
  props: Schema.Struct({ workspaceId: WorkspaceId, usage: PlanUsage }),
  model: Schema.Struct({
    choice: Schema.NullOr(Choice),
    message: Schema.String,
  }),
  message: Message,
}).make({
  init: () => ({ choice: null, message: "" }),
  update: {
    ClickedPlan: ($, { choice }) =>
      choice === "portal"
        ? $.run(
            ManageBilling.make({
              workspaceId: $.props.workspaceId,
              choice,
              changing: false,
            }),
          )
        : $.evolve({ choice, message: "" }),
    Cancelled: ($) => $.evolve({ choice: null }),
    Confirmed: ($) =>
      $.model.choice === null
        ? $.model
        : $.evolve({ choice: null }).run(
            ManageBilling.make({
              workspaceId: $.props.workspaceId,
              choice: $.model.choice,
              changing: $.props.usage.plan.name !== "free",
            }),
          ),
    PortalOpened: ($) => $.evolve({ message: "Opening Polar…" }),
    CheckoutOpened: ($) => $.evolve({ message: "Opening Polar…" }),
    ChangeRequested: ($) =>
      $.evolve({
        message: "Plan change requested. Usage will refresh shortly.",
      }),
    Failed: ($, { message }) => $.evolve({ message }),
  },
  view: (h, model) => {
    const { plan, payment: p, period, used } = h.props.usage;
    if (!p) return h.div;
    const busy = h.isRunning(ManageBilling);
    const option = p.options.find((o) => o.name === model.choice);
    const grant = p.status === "grant";
    const rate = plan.price.overageCentsPer100k;
    return Section(h).children(
      SectionHeader(h, { title: "Billing" }),
      h.div.class(cn("space-y-3 text-sm")).children(
        p.graceUntil &&
          h.p.children(
            "Your previous history allowance ends " +
              Format.moment(p.graceUntil) +
              ".",
          ),
        p.grantUntil &&
          h.p.children(
            "Complimentary access until " + Format.moment(p.grantUntil) + ".",
          ),
        p.status === "past_due" &&
          h.p.children(
            "Payment failed. Update your payment method in Polar to keep this plan.",
          ),
        p.status === "pending" &&
          h.p.children(
            p.resume
              ? "Continue your existing checkout in Polar."
              : "Checkout pending. Complete your Polar checkout or wait for it to expire.",
          ),
        p.status === "canceling" &&
          h.p.children("Your plan ends " + Format.moment(period.end) + "."),
        p.status === "active" &&
          h.p.children(
            p.next
              ? "Changes to " +
                  planTitle(p.next) +
                  " on " +
                  Format.moment(period.end) +
                  "."
              : "Renews " + Format.moment(period.end) + ".",
          ),
        !grant &&
          rate !== null &&
          h.p.children(
            "Estimated overage at this rate: $" +
              ((Math.max(used - plan.allowance, 0) * rate) / 10000000).toFixed(
                2,
              ) +
              " before tax. Earlier overages can still apply after a plan change.",
          ),
        !p.manage &&
          h.p.children("The billing owner manages this subscription."),
        p.manage &&
          !grant &&
          h.div.class(cn("flex flex-wrap gap-2")).children(
            p.status === "pending" &&
              p.resume &&
              Button(h, {
                variant: "outline",
                size: "sm",
                loading: busy,
                onPress: Message.ClickedPlan({ choice: p.resume }),
              }).children("Resume " + planTitle(p.resume) + " checkout"),
            (p.status === "free" || (p.status === "active" && !p.next)) &&
              p.options
                .filter((o) => o.name !== plan.name)
                .map((o) =>
                  Button(h, {
                    variant: "outline",
                    size: "sm",
                    loading: busy,
                    onPress: Message.ClickedPlan({ choice: o.name }),
                  })
                    .key(o.name)
                    .children(
                      planTitle(o.name) +
                        " · $" +
                        o.monthlyCents / 100 +
                        "/month",
                    ),
                ),
            plan.name !== "free" &&
              Button(h, {
                variant: "outline",
                size: "sm",
                loading: busy,
                onPress: Message.ClickedPlan({ choice: "portal" }),
              }).children("Manage billing"),
          ),
        option &&
          h.div.class(cn("space-y-2 rounded-lg border p-4")).children(
            h.p.children(
              planTitle(option.name) +
                " includes " +
                Format.count(option.allowance) +
                " deliveries each month. Extra deliveries cost $" +
                option.rate / 100 +
                " per 100,000, billed proportionally.",
            ),
            h.p.children(
              plan.name === "free"
                ? "Review the payment and taxes in Polar."
                : option.name === "scale"
                  ? "The upgrade takes effect now. Polar will charge the prorated difference immediately."
                  : "The downgrade takes effect at your next renewal.",
            ),
            h.div.class(cn("flex gap-2")).children(
              Button(h, {
                size: "sm",
                variant: "outline",
                onPress: Message.Cancelled(),
              }).children("Cancel"),
              Button(h, {
                size: "sm",
                onPress: Message.Confirmed(),
              }).children(
                plan.name === "free" ? "Continue to Polar" : "Confirm change",
              ),
            ),
          ),
        h.p.attr("role", "status").children(model.message),
      ),
    );
  },
});
export const PaymentSection = PaymentSectionNoDeps.pipe(
  Component.provide([ManageBilling.layer]),
);
