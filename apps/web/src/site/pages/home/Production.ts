/**
 * "Ready for real traffic": the two things that make Durablehooks safe to
 * depend on, what it is built on and that it is open source.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { production, type Reason } from "../../Content.ts";
import { Band, BandHeading, Lede, Wrap } from "../../components/Layout.ts";
import { Logo } from "../../components/Logo.ts";
import { Ticks } from "../../components/Ticks.ts";

export const Production = <M>(h: Html.H<M>) => {
  const reason = (each: Reason) =>
    h.div
      .class(cn("md:border-l md:pl-7"))
      .key(each.title)
      .children(
        h.h3
          .class(
            cn(
              "mb-1 flex items-center gap-2 text-xl font-semibold tracking-tight",
            ),
          )
          .children(Logo(h, { brand: each.brand, size: 21 }), each.title),
        h.p
          .class(
            cn("mb-3 max-w-md text-base leading-normal text-muted-foreground"),
          )
          .children(each.body),
        Ticks(h, {
          items: each.items,
          class: cn("gap-1 border-0 pt-0 text-sm"),
        }),
      );

  return Band(h, {
    heading: "production-heading",
    class: cn("py-10 max-md:py-7"),
  }).children(
    Wrap(h, { class: cn("suite-width grid gap-7 md:grid-cols-3") }).children(
      h.div.children(
        BandHeading(h, { id: "production-heading" }).children(
          production.heading,
        ),
        Lede(h).children(production.lede),
      ),
      production.reasons.map(reason),
    ),
  );
};
