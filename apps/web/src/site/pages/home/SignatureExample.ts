/** The result is an illustration, not a claim that the visitor's input was verified. */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Logo } from "../../components/Logo.ts";
import { Check, ShieldCheck } from "#ui/icons";

const examples = [
  [
    "TypeScript",
    `const event = stripe.webhooks.constructEvent(
  rawBody, signature, signingSecret
)

await handle(event)`,
  ],
  [
    "Python",
    `event = stripe.Webhook.construct_event(
    raw_body, signature, endpoint_secret
)

handle(event)`,
  ],
  [
    "CLI",
    `dh dev stripe --to localhost:3000/billing

# In another terminal
dh trigger stripe invoice.paid --dev`,
  ],
] as const;

export const SignatureExample = <M>(h: Html.H<M>) =>
  h.div
    .class(
      cn(
        "min-w-0 overflow-hidden rounded-xl border bg-foreground text-background shadow-lg dark:bg-muted dark:text-foreground",
      ),
    )
    .children(
      h.div
        .class(
          cn(
            "flex items-center gap-3 border-b border-current/15 p-5 font-mono text-sm",
          ),
        )
        .children(
          Logo(h, { brand: "stripe", size: 20 }),
          "Stripe / invoice.paid",
          h.span.class(cn("ml-auto text-xs opacity-70")).children("Example"),
        ),
      h.fieldset
        .attr("aria-label", "Stripe example")
        .class(cn("example-switch grid min-w-0 grid-cols-3 text-sm"))
        .children(
          examples.map(([title, code], i) =>
            h.div
              .key(title)
              .class(cn("contents"))
              .children(
                h.label
                  .class(
                    cn(
                      "cursor-pointer border-b border-current/20 py-3 text-center",
                    ),
                  )
                  .children(
                    h.input
                      .attrs({
                        type: "radio",
                        name: "signature-language",
                        value: title,
                        checked: i === 0 ? "checked" : undefined,
                      })
                      .class(cn("sr-only")),
                    title,
                  ),
                h.div
                  .class(cn("col-span-full row-start-2 min-w-0"))
                  .children(
                    h.pre
                      .class(
                        cn(
                          "overflow-x-auto px-5 py-7 font-mono text-sm leading-7 max-sm:text-xs",
                        ),
                      )
                      .children(h.code.children(code)),
                  ),
              ),
          ),
        ),
      h.details
        .class(cn("group border-t border-current/15 text-sm"))
        .children(
          h.summary
            .class(
              cn(
                "flex cursor-pointer list-none flex-wrap items-center justify-between gap-3 p-5",
              ),
            )
            .children(
              h.span
                .class(cn("flex items-center gap-2 group-open:hidden"))
                .children(Check(h), "Signature verified"),
              h.span
                .class(cn("hidden items-center gap-2 group-open:flex"))
                .children(ShieldCheck(h), "Signature rejected"),
              h.span
                .class(cn("underline underline-offset-4 group-open:hidden"))
                .children("Try an invalid signature"),
              h.span
                .class(
                  cn("hidden underline underline-offset-4 group-open:inline"),
                )
                .children("Restore signature"),
            ),
          h.p
            .class(cn("px-5 pb-5"))
            .children(
              "Changing the signed body breaks verification. With enforcement on, the event is held before forwarding.",
            ),
        ),
    );
