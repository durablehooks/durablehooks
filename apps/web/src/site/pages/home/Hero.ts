/** The two ways in are a hosted quickstart and a local CLI walkthrough. */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import { hero } from "../../Content.ts";
import { Icon } from "../../components/Icon.ts";
import { Actions, Wrap } from "../../components/Layout.ts";
import type { Links } from "../../Links.ts";
import { Diagram } from "./Diagram.ts";

export const Hero = <M>(h: Html.H<M>, { links }: { readonly links: Links }) =>
  h.div.class(cn("overflow-hidden")).children(
    Wrap(h, {
      class: cn(
        "suite-width grid items-center pt-12 pb-6 md:grid-cols-2 md:py-10",
      ),
    }).children(
      h.div.class(cn("relative z-1")).children(
        h.h1
          .class(cn("suite-title font-semibold"))
          .children(
            hero.headline,
            h.span.class(cn("block")).children(hero.accent),
          ),
        h.p
          .class(
            cn(
              "mt-5 max-w-md text-xl leading-normal tracking-tight text-pretty text-muted-foreground max-lg:text-md",
            ),
          )
          .children(hero.lede),
        Actions(h, { class: cn("mt-7") }).children(
          h.a
            .attr("href", links[hero.start.link])
            .class(
              buttonVariants({
                size: "lg",
                class: cn("px-6 text-base max-sm:px-3 max-sm:text-sm"),
              }),
            )
            .children(hero.start.label),
          h.a
            .attr("href", links[hero.setup.link])
            .class(
              buttonVariants({
                variant: "outline",
                size: "lg",
                class: cn("text-base max-sm:px-3 max-sm:text-sm"),
              }),
            )
            .children(Icon(h, "Terminal", 16), hero.setup.label),
        ),
      ),
      Diagram(h),
    ),
  );
