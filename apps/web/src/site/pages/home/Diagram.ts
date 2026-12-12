/** Each half has a flexible SVG between fixed-size labels and the shared
 * hub. Only the wires stretch when the viewport narrows. */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import * as Icons from "#ui/icons";
import { brands, hero } from "../../Content.ts";
import { Icon } from "../../components/Icon.ts";
import { Logo } from "../../components/Logo.ts";
import type { Links } from "../../Links.ts";

const sources = ["stripe", "github", "shopify"] as const;
const destinations = [
  ["Globe", "Your API"],
  ["AppWindow", "Staging"],
  ["Terminal", "localhost"],
] as const;

const wires = [
  ["M0 20 C120 20 100 90 220 90", "animation-delay-900"],
  ["M0 90 H220", "animation-delay-1800"],
  ["M0 160 C120 160 100 90 220 90", "animation-delay-300"],
] as const;

const Lines = <M>(h: Html.H<M>, inbound: boolean) =>
  h.svg
    .attrs({ viewBox: "0 0 220 180", preserveAspectRatio: "none" })
    .class(
      cn(
        "h-45 min-w-0 flex-1",
        inbound ? "text-inbound" : "-scale-x-100 text-outbound",
      ),
    )
    .children(
      wires.flatMap(([d, delay]) => {
        const path = h.path.attrs({
          d,
          fill: "none",
          "vector-effect": "non-scaling-stroke",
        });
        return [
          path
            .key(d)
            .attrs({ "data-slot": "wire", "stroke-width": "1.5" })
            .class(cn("stroke-current/30")),
          path
            .key(delay)
            .attrs({
              "data-slot": "flow",
              "stroke-width": "3",
              "stroke-linecap": "round",
              "stroke-dasharray": "14 464",
              "stroke-dashoffset": "478",
            })
            .class(
              cn(
                "animate-flow stroke-current motion-reduce:hidden",
                delay,
                !inbound && "suite-reverse",
              ),
            ),
        ];
      }),
    );

export const Diagram = <M>(h: Html.H<M>, links: Links) => {
  const chip = () =>
    h.span.class(
      cn(
        "suite-chip flex h-10 items-center gap-3 rounded-full border bg-background px-4 text-sm font-medium shadow-xs max-sm:gap-1 max-sm:px-1.5 max-sm:text-xs",
      ),
    );
  const column = () => h.div.class(cn("flex h-45 flex-col justify-between"));
  const side = (inbound: boolean) =>
    h.a
      .attr("href", inbound ? links.receive : links.deliver)
      .class(
        cn(
          "min-w-0 flex-1 pt-6 pb-8 hover:brightness-95 focus-visible:-outline-offset-4 max-sm:py-5",
          inbound
            ? "bg-linear-to-r from-inbound/4 to-inbound/10"
            : "border-l from-outbound/5 to-outbound/12 bg-linear-to-l",
        ),
      )
      .children(
        h.span
          .class(cn("block text-lg font-medium tracking-tight max-sm:text-sm"))
          .children(
            h.strong
              .class(
                cn(
                  "font-semibold max-sm:block",
                  inbound ? "text-inbound" : "text-outbound",
                ),
              )
              .children(inbound ? "Receive" : "Deliver"),
            inbound ? " from providers" : " to your app",
          ),
        h.div
          .attr("aria-hidden", "true")
          .class(
            cn(
              "mt-5 flex items-center max-sm:mt-3",
              inbound
                ? "pl-10 max-md:pl-4 max-sm:pl-2"
                : "flex-row-reverse pr-10 max-md:pr-4 max-sm:pr-2",
            ),
          )
          .children(
            inbound
              ? column().children(
                  sources.map((brand) =>
                    chip()
                      .key(brand)
                      .children(
                        Logo(h, { brand, size: 16 }),
                        brands[brand].name,
                      ),
                  ),
                )
              : column().children(
                  destinations.map(([icon, label]) =>
                    chip()
                      .key(label)
                      .children(
                        Icon(h, icon, 16).class(cn("text-outbound")),
                        label,
                      ),
                  ),
                ),
            Lines(h, inbound),
          ),
      );
  return h.div
    .class(
      cn(
        "suite-map mt-11 w-full overflow-hidden rounded-3xl border bg-background shadow-sm max-sm:mt-8 max-sm:rounded-2xl",
      ),
    )
    .children(
      h.div.class(cn("relative flex")).children(
        side(true),
        side(false),
        h.div
          .attrs({
            role: "img",
            "aria-label":
              "Webhooks from Stripe, GitHub and Shopify pass through Durablehooks to your API, staging and localhost",
          })
          .class(
            cn(
              "pointer-events-none absolute bottom-15 left-1/2 flex size-31 -translate-x-1/2 flex-col items-center justify-center gap-2 rounded-3xl border-4 border-background bg-primary text-sm font-medium text-primary-foreground shadow-spectrum max-md:bottom-18 max-md:size-25 max-sm:bottom-18 max-sm:size-19 max-sm:gap-1 max-sm:rounded-2xl max-sm:border-2 max-sm:text-2xs",
            ),
          )
          .children(Icons.Hook(h, 28), "Durablehooks"),
      ),
      h.div
        .class(
          cn(
            "relative flex items-center justify-center gap-14 border-t px-10 py-4 max-md:gap-5 max-sm:justify-around max-sm:gap-1 max-sm:pr-8 max-sm:pl-1",
          ),
        )
        .children(
          hero.shortcuts.map((item) =>
            h.a
              .key(item.link)
              .attr("href", links[item.link])
              .class(
                cn(
                  "flex items-center gap-2 text-sm font-medium hover:underline max-sm:flex-col max-sm:gap-1 max-sm:text-2xs",
                ),
              )
              .children(
                Icon(h, item.icon, 16).class(cn("text-muted-foreground")),
                item.label,
              ),
          ),
          h.details
            .class(
              cn(
                "suite-motion absolute right-3 max-sm:right-1 motion-reduce:hidden",
              ),
            )
            .children(
              h.summary
                .class(
                  cn(
                    "flex size-7 cursor-pointer items-center justify-center rounded-full border text-xs hover:bg-muted",
                  ),
                )
                .children(
                  h.span.children(
                    h.span.attr("aria-hidden", "true").children("Ⅱ"),
                    h.span.class(cn("sr-only")).children("Pause animation"),
                  ),
                  h.span.children(
                    h.span.attr("aria-hidden", "true").children("▶"),
                    h.span.class(cn("sr-only")).children("Play animation"),
                  ),
                ),
            ),
        ),
    );
};
