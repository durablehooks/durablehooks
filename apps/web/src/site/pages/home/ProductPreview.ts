/** A small, labelled dashboard example with no tenant data or external assets. */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Orbit } from "#ui/logo";
import { Dot } from "#ui/status";
import { Logo } from "../../components/Logo.ts";
import { brands } from "../../Content.ts";
import { Wrap } from "../../components/Layout.ts";
import type { Links } from "../../Links.ts";

const providers = [
  "stripe",
  "github",
  "shopify",
  "gitlab",
  "clerk",
  "resend",
] as const;
const rows = [
  ["stripe", "invoice.paid", "billing", "503", "Retrying"],
  ["github", "push", "deploy", "204", "Delivered"],
  ["shopify", "orders/create", "warehouse", "200", "Delivered"],
] as const;
export const ProductPreview = <M>(h: Html.H<M>, links: Links) =>
  Wrap(h).children(
    h.div
      .class(
        cn(
          "flex flex-wrap items-center justify-between gap-5 border-y py-7 max-sm:grid max-sm:grid-cols-2",
        ),
      )
      .children(
        h.span
          .class(cn("text-sm text-muted-foreground max-sm:col-span-full"))
          .children("Works with"),
        providers.map((brand) =>
          h.span
            .key(brand)
            .class(
              cn(
                "inline-flex items-center gap-2 text-lg font-semibold tracking-tight",
              ),
            )
            .children(Logo(h, { brand, size: 23 }), brands[brand].name),
        ),
      ),
    h.section.class(cn("py-14 max-sm:py-8")).children(
      h.h2
        .class(cn("text-3xl font-semibold tracking-tight text-balance"))
        .children("Follow a webhook from sender to response."),
      h.p
        .class(cn("mt-3 mb-7 text-base text-muted-foreground"))
        .children(
          "Find the failing endpoint, inspect the payload and ",
          h.a
            .attr("href", links.replay)
            .class(cn("text-link hover:underline"))
            .children("replay just that delivery."),
        ),
      h.div.class(cn("rounded-xl border bg-muted p-4 max-sm:p-1")).children(
        h.div
          .class(
            cn("overflow-hidden rounded-lg border bg-background shadow-sm"),
          )
          .children(
            h.div
              .class(
                cn("flex items-center gap-3 border-b p-4 text-sm font-medium"),
              )
              .children(
                Orbit(h, 24, true),
                "Acme / Production",
                h.span
                  .class(cn("ml-auto text-xs text-muted-foreground"))
                  .children("Example dashboard"),
              ),
            h.div.class(cn("grid md:grid-cols-5")).children(
              h.div
                .class(
                  cn(
                    "space-y-4 border-r bg-muted/50 p-5 text-sm text-muted-foreground max-md:hidden",
                  ),
                )
                .children(
                  h.p.children("Overview"),
                  h.p.children("Issues"),
                  h.p
                    .class(
                      cn(
                        "rounded-md bg-accent p-2 font-medium text-foreground",
                      ),
                    )
                    .children("Incoming events"),
                  h.p.children("Sources"),
                  h.p.children("Destinations"),
                ),
              h.div.class(cn("min-w-0 p-6 max-sm:p-3 md:col-span-4")).children(
                h.p
                  .class(cn("mb-5 text-xl font-semibold tracking-tight"))
                  .children("Incoming events"),
                h.div.class(cn("overflow-hidden rounded-lg border")).children(
                  rows.map(([brand, event, destination, code, status]) =>
                    h.div
                      .key(event)
                      .class(
                        cn(
                          "grid grid-cols-2 items-center gap-3 border-b p-4 text-sm last:border-0 sm:grid-cols-4 max-sm:p-3",
                        ),
                      )
                      .children(
                        h.span
                          .class(cn("flex items-center gap-2 font-medium"))
                          .children(Logo(h, { brand, size: 16 }), event),
                        h.span
                          .class(cn("text-muted-foreground max-sm:hidden"))
                          .children(destination),
                        h.code.class(cn("max-sm:hidden")).children(code),
                        h.span
                          .class(cn("flex items-center justify-end gap-2"))
                          .children(
                            Dot(h, {
                              tone:
                                status === "Retrying" ? "warning" : "success",
                            }),
                            status,
                          ),
                      ),
                  ),
                ),
              ),
            ),
          ),
      ),
    ),
  );
