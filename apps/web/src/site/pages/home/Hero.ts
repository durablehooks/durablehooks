/** Only an explicit Try action creates or resumes the temporary inbox. */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

import { buttonVariants } from "#ui/button";
import { ShortArrow } from "#ui/icons";
import { hero } from "../../Content.ts";
import { Actions, Wrap } from "../../components/Layout.ts";
import type { Links } from "../../Links.ts";
import { Diagram } from "./Diagram.ts";

export const Hero = <M>(h: Html.H<M>, { links }: { readonly links: Links }) =>
  h.div.class(cn("overflow-hidden")).children(
    Wrap(h, {
      class: cn(
        "suite-width grid items-center pt-10 pb-5 md:grid-cols-2 md:py-10",
      ),
    }).children(
      h.div.class(cn("relative z-1")).children(
        h.h1
          .class(cn("suite-title font-semibold text-balance"))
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
          h.form.attrs({ method: "post", action: "/inbox/workspace" }).children(
            h.button
              .attr("type", "submit")
              .class(
                buttonVariants({
                  size: "lg",
                  class: cn("px-5 max-sm:px-3"),
                }),
              )
              .children("Try Durablehooks", ShortArrow(h)),
          ),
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
      Diagram(h),
    ),
  );
