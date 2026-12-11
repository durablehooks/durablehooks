import { OperatorPlan } from "@durablehooks/api/AdminApi";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Reason } from "@durablehooks/tenancy/domain/OperatorAction";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Button } from "#ui/button";
import { Section, SectionHeader } from "#ui/page";
import { ReasonDialog } from "../../components/ReasonDialog.ts";
import { LogTag, UsageTag } from "../../queries/tags.ts";
import { AdminClient } from "../../services/AdminClient.ts";
import * as Failure from "../../services/Failure.ts";

const Plan = Schema.Literals(["free", "pro", "scale"]);
const Message = UiSchema.TaggedEnum({
  Requested: { plan: Plan },
  Cancelled: {},
  Submitted: { reason: Schema.optional(Schema.String) },
  Completed: { error: Schema.NullOr(Schema.String) },
});
export class GrantPlan extends Command.Service<GrantPlan>()("usage/GrantPlan", {
  args: { workspaceId: WorkspaceId, plan: Plan, reason: Reason },
  success: Message,
  invalidates: () => [UsageTag, LogTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ workspaceId, plan, reason }) =>
        api.usage
          .grant({
            params: { workspaceId },
            payload: { plan, reason, days: 30 },
          })
          .pipe(
            Effect.match({
              onSuccess: () => Message.Completed({ error: null }),
              onFailure: (e) =>
                Message.Completed({ error: Failure.from(e).message }),
            }),
          );
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
export const PlanGrantNoDeps = Html.component({
  name: "PlanGrant",
  props: Schema.Struct({ workspaceId: WorkspaceId, billing: OperatorPlan }),
  model: Schema.Struct({
    plan: Schema.NullOr(Plan),
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
}).make({
  init: () => ({ plan: null, error: null }),
  update: {
    Requested: ($, { plan }) => $.evolve({ plan, error: null }),
    Cancelled: ($) => $.evolve({ plan: null, error: null }),
    Submitted: ($, { reason }) =>
      !$.model.plan || !reason || !Schema.is(Reason)(reason)
        ? $.evolve({ error: "Give a reason in 1 to 500 characters." })
        : $.evolve({ error: null }).run(
            GrantPlan.make({
              workspaceId: $.props.workspaceId,
              plan: $.model.plan,
              reason,
            }).pipe(Command.afterRefetch("10 seconds")),
          ),
    Completed: ($, { error }) =>
      error ? $.evolve({ error }) : $.evolve({ plan: null, error: null }),
  },
  view: (h, model) => {
    const b = h.props.billing;
    const revoke = model.plan === "free";
    const title = (plan: string) =>
      plan.charAt(0).toUpperCase() + plan.slice(1);
    return Section(h).children(
      SectionHeader(h, { title: title(b.name) + " plan" }),
      h.div.class(cn("space-y-2 text-sm")).children(
        h.p.children(
          Format.count(b.used) +
            " of " +
            Format.count(b.allowance) +
            " billable deliveries this period",
        ),
        h.p.children(
          title(b.source) +
            " · " +
            b.status.replace("_", " ") +
            (b.until
              ? " · " +
                (b.source === "grant" || b.status === "canceling"
                  ? "Ends "
                  : "Renews ") +
                Format.moment(b.until)
              : ""),
        ),
        b.graceUntil &&
          h.p.children("History grace ends " + Format.moment(b.graceUntil)),
        h.p
          .class(cn("text-muted-foreground"))
          .children(
            b.pending
              ? "Updating environments"
              : b.checked
                ? "Last checked " + Format.moment(b.checked)
                : "Awaiting first check",
          ),
        b.source !== "subscription" &&
          b.status !== "pending" &&
          h.div.class(cn("flex flex-wrap gap-2")).children(
            (["pro", "scale", "free"] as const).map((plan) =>
              plan === "free" && b.source !== "grant"
                ? false
                : Button(h, {
                    variant: "outline",
                    size: "sm",
                    onPress: Message.Requested({ plan }),
                  })
                    .key(plan)
                    .children(
                      plan === "free"
                        ? "Revoke grant"
                        : "Grant " + title(plan) + " for 30 days",
                    ),
            ),
          ),
      ),
      ReasonDialog(h, {
        key: "grant",
        open: model.plan !== null,
        title: revoke
          ? "Revoke this grant?"
          : "Grant " + title(model.plan ?? "") + " for 30 days?",
        description: revoke
          ? "Free limits apply immediately. Older history may be deleted."
          : "The plan takes effect immediately without a charge. It replaces any existing grant. Free limits and history apply when it expires.",
        reason: "required",
        confirm: revoke ? "Revoke grant" : "Grant plan",
        destructive: revoke,
        busy: h.isRunning(GrantPlan),
        error: model.error,
        onSubmit: (reason) => Message.Submitted({ reason }),
        onCancel: Message.Cancelled(),
      }),
    );
  },
});
export const PlanGrant = PlanGrantNoDeps.pipe(
  Component.provide([GrantPlan.layer]),
);
