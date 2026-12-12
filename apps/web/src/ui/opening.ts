/** The same neutral frame while identifying the viewer and finding their
 * environment. Nothing suggests access to any particular screen yet. */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Centered, CenteredMark } from "#ui/centered";

export const Opening = <Msg>(h: Html.H<Msg>, label = "Loading…") =>
  Centered(h)
    .attr("aria-busy", "true")
    .children(
      CenteredMark(h),
      h.span.class(cn("sr-only")).children(label),
      h.div
        .attr("aria-hidden", "true")
        .class(
          cn(
            "mx-auto h-1 w-24 rounded-full bg-border motion-safe:animate-skeleton",
          ),
        ),
    );
