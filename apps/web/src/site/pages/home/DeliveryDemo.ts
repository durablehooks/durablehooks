/**
 * An example request and two independent deliveries. Native disclosures
 * switch between outcomes without a script, account or network request.
 * The example stops at the HTTP response. Only the app knows what it did.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import { CodeBlock } from "#ui/code";
import * as Icons from "#ui/icons";
import { Dot, type Tone } from "#ui/status";
import { Logo } from "../../components/Logo.ts";

const invoice = {
  id: "evt_example",
  type: "invoice.paid",
  data: {
    object: {
      id: "in_example",
      amount_paid: 1500,
      currency: "usd",
    },
  },
};

const row = cn(
  "flex min-h-14 items-center justify-between gap-3 border-t px-5 py-3 max-sm:px-3",
);

const result = <M>(h: Html.H<M>, tone: Tone, text: string) =>
  h.span
    .class(
      cn("flex items-center gap-1.5 text-xs font-medium whitespace-nowrap"),
    )
    .children(Dot(h, { tone, size: "sm" }), text);

const request = <M>(h: Html.H<M>, invalid: boolean) =>
  h.div.children(
    h.div
      .class(cn(row))
      .children(
        h.code.class(cn("text-xs")).children("Stripe-Signature"),
        invalid
          ? result(h, "destructive", "Signature mismatch")
          : result(h, "success", "Verified"),
      ),
    h.div
      .class(cn(row))
      .children(
        invalid
          ? h.span.children("Held")
          : h.code.class(cn("text-xs")).children("POST /billing"),
        invalid
          ? result(h, "none", "No deliveries")
          : result(h, "success", "204 No Content"),
      ),
  );

const payload = <M>(h: Html.H<M>) =>
  h.details.class(cn("group border-t bg-muted/30")).children(
    h.summary
      .class(
        cn(
          "flex cursor-pointer list-none items-center gap-2 px-5 py-3 text-xs font-medium hover:underline focus-visible:-outline-offset-4 max-sm:px-3",
        ),
      )
      .children(
        Icons.Down(h).class(cn("group-open:rotate-180")),
        "View payload",
      ),
    CodeBlock(h, {
      class: cn("px-5 pt-0 whitespace-pre-wrap break-words max-sm:px-3"),
    }).children(JSON.stringify(invoice, null, 2)),
  );

const destination = <M>(h: Html.H<M>, name: string, attempts: string) =>
  h.div
    .class(cn(row))
    .attr("data-destination", name)
    .children(
      h.div
        .class(cn("grid gap-1"))
        .children(
          h.code.class(cn("font-medium")).children(name),
          h.span.class(cn("text-xs text-muted-foreground")).children(attempts),
        ),
    );
// Only this row changes on replay. The successful destination is rendered once.
const billing = <M>(h: Html.H<M>, replayed: boolean) =>
  destination(h, "billing", replayed ? "2 attempts" : "1 attempt").children(
    replayed
      ? h.span
          .class(cn("flex items-center gap-2"))
          .children(
            result(h, "destructive", "503"),
            Icons.ShortArrow(h).class(cn("text-muted-foreground")),
            result(h, "success", "204"),
          )
      : result(h, "destructive", "503 Service Unavailable"),
  );

export const DeliveryDemo = <M>(h: Html.H<M>, verify: boolean) => {
  const outcome = verify ? request : billing;
  return h.div
    .class(
      cn(
        "min-w-0 overflow-hidden rounded-2xl border bg-background text-sm shadow-sm",
      ),
    )
    .attr("data-slot", verify ? "example-request" : "example-delivery")
    .children(
      h.div
        .class(cn("flex items-center gap-2 px-5 py-4 max-sm:px-3"))
        .children(
          Logo(h, { brand: "stripe", size: 18 }),
          h.code.class(cn("font-medium")).children(invoice.type),
          h.span
            .class(cn("ml-auto text-xs text-muted-foreground"))
            .children("Example"),
        ),
      h.details.class(cn("group peer")).children(
        h.summary
          .class(
            cn(
              row,
              "cursor-pointer list-none flex-wrap bg-muted/30 text-xs text-muted-foreground focus-visible:-outline-offset-4",
            ),
          )
          .children(
            verify
              ? h.code.children("POST /stripe")
              : h.span.children(
                  h.span
                    .class(cn("group-open:hidden"))
                    .children("1 of 2 delivered"),
                  h.span
                    .class(cn("hidden group-open:inline"))
                    .children("2 of 2 delivered"),
                ),
            h.span
              .class(
                buttonVariants({
                  size: "sm",
                  class: cn("group-open:hidden"),
                }),
              )
              .children(
                verify ? Icons.ShieldCheck(h, 14) : Icons.Replay(h, 14),
                verify ? "Try invalid signature" : "Replay delivery",
              ),
            h.span
              .class(
                buttonVariants({
                  size: "sm",
                  variant: "outline",
                  class: cn("hidden group-open:inline-flex"),
                }),
              )
              .children("Reset example"),
          ),
        outcome(h, true),
      ),
      h.div.class(cn("peer-open:hidden")).children(outcome(h, false)),
      verify
        ? payload(h)
        : destination(h, "analytics", "1 attempt").children(
            result(h, "success", "200 OK"),
          ),
    );
};
