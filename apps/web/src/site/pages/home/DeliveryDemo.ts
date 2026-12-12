/** A local example, with a native disclosure for the alternate signature
 * or the replay. Nothing here submits a request to the user's account. */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import { Dot } from "#ui/status";
import { Logo } from "../../components/Logo.ts";

export const DeliveryDemo = <M>(h: Html.H<M>, verify: boolean) => {
  const row = (label: string, result: string, ok: boolean, bar?: string) =>
    h.div
      .class(
        cn(
          "flex min-h-12 items-center gap-3 border-t px-5 text-sm max-sm:gap-2 max-sm:px-3",
        ),
      )
      .children(
        h.span.class(cn("font-medium")).children(label),
        h.span
          .class(cn("flex flex-1", bar && "rounded-full bg-muted"))
          .children(
            bar &&
              h.span.class(
                cn(
                  "h-2 rounded-full",
                  bar,
                  ok ? "bg-success" : "bg-destructive",
                ),
              ),
          ),
        h.span
          .class(cn("flex items-center gap-1.5 font-mono text-xs"))
          .children(
            Dot(h, { tone: ok ? "success" : "destructive", size: "sm" }),
            result,
          ),
      );
  const outcome = (changed: boolean) =>
    verify
      ? h.div.children(
          row(
            "Stripe signature",
            changed ? "Signature mismatch" : "Valid",
            !changed,
          ),
          row(
            changed ? "Held for review" : "Billing API",
            changed ? "401" : "200 OK",
            !changed,
          ),
          h.p
            .class(cn("border-t bg-muted/50 px-5 py-4 font-medium"))
            .children(changed ? "Order #842 unchanged" : "Order #842 paid"),
        )
      : h.div.children(
          row("Audit log", "200 OK", true, "w-1/4"),
          row("Billing", "503", false, "w-1/2"),
          changed
            ? row("Billing replay", "200 OK", true, "ml-auto w-1/3")
            : h.div
                .class(
                  cn(
                    "flex min-h-12 items-center border-t px-5 text-sm text-muted-foreground",
                  ),
                )
                .children("Billing is back online."),
          h.p
            .class(cn("border-t bg-muted/50 px-5 py-4 font-medium"))
            .children(
              changed
                ? "✓ Both destinations delivered"
                : "1 of 2 destinations delivered",
            ),
        );
  return h.div
    .class(cn("overflow-hidden rounded-2xl border bg-background shadow-sm"))
    .children(
      h.div
        .class(cn("flex items-center gap-2 px-5 py-4 text-sm"))
        .children(
          Logo(h, { brand: "stripe", size: 18 }),
          h.code.children("invoice.paid"),
          h.span
            .class(cn("ml-auto text-xs text-muted-foreground"))
            .children("Demo"),
        ),
      h.details.class(cn("group peer")).children(
        h.summary.class(cn("flex cursor-pointer list-none flex-col")).children(
          h.span
            .class(
              cn(
                "flex items-center justify-between gap-2 border-t px-5 py-3 text-sm text-muted-foreground max-sm:px-3",
              ),
            )
            .children(
              verify ? "Signature check" : "Delivery timeline",
              h.span
                .class(
                  buttonVariants({
                    size: "sm",
                    class: cn("group-open:hidden"),
                  }),
                )
                .children(verify ? "Try invalid signature" : "Replay billing"),
              h.span
                .class(
                  buttonVariants({
                    size: "sm",
                    variant: "outline",
                    class: cn("hidden group-open:inline-flex"),
                  }),
                )
                .children("Reset demo"),
            ),
        ),
        outcome(true),
      ),
      h.div.class(cn("peer-open:hidden")).children(outcome(false)),
    );
};
