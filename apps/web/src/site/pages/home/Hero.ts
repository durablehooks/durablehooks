/**
 * The top of the home page: what Durablehooks is in one line, the two
 * ways to start, and the diagram of what it does.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import { hero } from "../../Content.ts";
import { Actions, Wrap } from "../../components/Layout.ts";
import type { Links } from "../../Links.ts";
import { Diagram } from "./Diagram.ts";

export const Hero = <M>(h: Html.H<M>, options: { readonly links: Links }) =>
  h.div
    .class(
      cn("hero-glow relative pt-20 pb-10 text-center max-md:pt-11 max-md:pb-7"),
    )
    .children(
      h.div
        .attr("aria-hidden", "true")
        .class(cn("dot-grid pointer-events-none absolute inset-0")),
      Wrap(h, {
        class: cn("suite-width relative flex flex-col items-center"),
      }).children(
        h.h1
          .class(cn("suite-title mb-5 font-semibold text-balance"))
          .children(
            hero.headline,
            h.span
              .class(cn("spectrum bg-clip-text text-transparent md:block"))
              .children(hero.accent),
          ),
        h.p
          .class(
            cn(
              "mb-7 text-xl leading-normal tracking-tight text-balance text-muted-foreground max-sm:text-md",
            ),
          )
          .children(hero.lede, h.br, hero.scope),
        Actions(h, { class: cn("justify-center max-sm:gap-2") }).children(
          h.a
            .attr("href", options.links[hero.start.link])
            .class(
              buttonVariants({
                size: "lg",
                class: cn("text-base max-sm:px-3 max-sm:text-sm"),
              }),
            )
            .children(hero.start.label),
          h.a
            .attr("href", options.links[hero.setup.link])
            .class(
              buttonVariants({
                variant: "outline",
                size: "lg",
                class: cn("text-base max-sm:px-3 max-sm:text-sm"),
              }),
            )
            .children(hero.setup.label),
        ),
        h.div
          .class(
            cn(
              "mt-4 flex flex-wrap items-center justify-center gap-x-3 gap-y-2 text-xs text-muted-foreground",
            ),
          )
          .children(
            h.code
              .class(
                cn(
                  "rounded-md border bg-background px-2.5 py-1.5 text-foreground select-all",
                ),
              )
              .children(hero.demo),
            hero.note,
          ),
        Diagram(h, options.links),
      ),
    );
