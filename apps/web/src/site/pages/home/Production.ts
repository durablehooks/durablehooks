/**
 * "Ready for real traffic": the two things that make Durablehooks safe to
 * depend on, what it is built on and that it is open source.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Card } from "#ui/card";
import { production, type Reason } from "../../Content.ts";
import { Band, BandHeading, Lede, Wrap } from "../../components/Layout.ts";
import { Logo } from "../../components/Logo.ts";
import { Ticks } from "../../components/Ticks.ts";

export const Production = <M>(h: Html.H<M>) => {
  const reason = (each: Reason) =>
    Card(h, { class: cn("p-5.5") })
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
            cn("mb-4 max-w-md text-base leading-normal text-muted-foreground"),
          )
          .children(each.body),
        Ticks(h, { items: each.items }),
      );

  return Band(h, { heading: "production-heading" }).children(
    Wrap(h).children(
      BandHeading(h, { id: "production-heading" }).children(production.heading),
      Lede(h, { class: cn("mb-7") }).children(production.lede),
      h.div
        .class(cn("grid grid-cols-2 gap-4 max-md:grid-cols-1"))
        .children(production.reasons.map(reason)),
    ),
  );
};
