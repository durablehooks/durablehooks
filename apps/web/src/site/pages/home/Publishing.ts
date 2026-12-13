/** One publish fans out only to this customer's matching subscriptions. */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { CodeBlock } from "#ui/code";
import { ArrowUpRight } from "#ui/icons";
import { Dot } from "#ui/status";
import { ExampleInfo } from "./ExampleInfo.ts";

const event = {
  recipient: "northwind",
  id: "shipment_42",
  type: "order.shipped",
  data: { orderId: "order_42" },
};

export const Publishing = <M>(h: Html.H<M>) =>
  h.div
    .class(
      cn("min-w-0 overflow-hidden rounded-xl border bg-background text-sm"),
    )
    .children(
      h.div
        .class(cn("flex items-center gap-2 border-b px-5 py-4 max-sm:px-3"))
        .children(
          ArrowUpRight(h, 17),
          h.code.class(cn("font-medium")).children(event.type),
          h.span
            .class(cn("ml-auto text-xs text-muted-foreground"))
            .children("Example"),
        ),
      h.div
        .class(
          cn(
            "flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-5 py-4 max-sm:px-3",
          ),
        )
        .children(
          h.span.children("Customer ", h.code.children(event.recipient)),
          ExampleInfo(
            h,
            "publish-request",
            "View publish request",
            CodeBlock(h, {
              class: cn("whitespace-pre-wrap break-words"),
            }).children(JSON.stringify(event, null, 2)),
          ),
        ),
      ["warehouse", "audit"].map((endpoint) =>
        h.div
          .key(endpoint)
          .class(
            cn(
              "flex flex-wrap items-center justify-between gap-2 border-b px-5 py-4 last:border-b-0 max-sm:px-3",
            ),
          )
          .children(
            h.code.children(event.recipient + "." + endpoint),
            h.span
              .class(cn("flex items-center gap-2"))
              .children(Dot(h, { tone: "success" }), "204 No Content"),
          ),
      ),
    );
