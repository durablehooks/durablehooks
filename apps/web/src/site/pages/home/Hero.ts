/** Keep both directions of delivery behind the same setup link. */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { quickstartTrigger } from "../../components/Quickstart.ts";
import { buttonVariants } from "#ui/button";
import { ShortArrow } from "#ui/icons";
import { hero } from "../../Content.ts";
import { Actions, Wrap } from "../../components/Layout.ts";
import type { Links } from "../../Links.ts";
import { SignatureExample } from "./SignatureExample.ts";

export const Hero = <M>(h: Html.H<M>, { links }: { readonly links: Links }) =>
  h.div.class(cn("overflow-hidden")).children(
    Wrap(h, {
      class: cn(
        "suite-width grid items-center gap-9 py-10 lg:grid-cols-2 lg:gap-14 lg:py-20",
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
          h.button
            .attrs(quickstartTrigger)
            .class(
              buttonVariants({
                size: "lg",
                class: cn("px-5 max-sm:px-3"),
              }),
            )
            .children(hero.start.label, ShortArrow(h)),
          h.a
            .attr("href", links[hero.docs.link])
            .class(
              buttonVariants({
                variant: "outline",
                size: "lg",
                class: cn("px-5 max-sm:px-3"),
              }),
            )
            .children(hero.docs.label),
        ),
        h.a
          .attr("href", links[hero.local.link])
          .class(
            cn(
              "mt-3 inline-block text-sm text-muted-foreground hover:text-foreground hover:underline",
            ),
          )
          .children(hero.local.label),
      ),
      SignatureExample(h),
    ),
  );
