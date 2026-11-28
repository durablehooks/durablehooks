/**
 * "Ready for real traffic": the two things that make Durablehooks safe to
 * depend on, what it is built on and that it is open source.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Card } from "#ui/card";
import type { BrandKey } from "../../Content.ts";
import { Band, BandHeading, Lede, Wrap } from "../../components/Layout.ts";
import { Logo } from "../../components/Logo.ts";
import { Ticks } from "../../components/Ticks.ts";

export const Production = <M>(h: Html.H<M>) => {
  const reason = (each: {
    readonly brand: BrandKey;
    readonly title: string;
    readonly body: string;
    readonly items: ReadonlyArray<string>;
  }) =>
    Card(h, { class: "p-5.5" })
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
      BandHeading(h, { id: "production-heading" }).children(
        "Ready for real traffic",
      ),
      Lede(h, { class: "mb-7" }).children(
        "Built on Cloudflare Workers and Durable Objects.",
      ),
      h.div.class(cn("grid grid-cols-2 gap-4 max-md:grid-cols-1")).children(
        reason({
          brand: "cloudflare",
          title: "Dependable at the edge",
          body: "Every webhook is written to durable storage before it is acknowledged.",
          items: [
            "Accepts webhooks while your app is down",
            "Isolated storage for every environment",
            "At-least-once delivery",
          ],
        }),
        reason({
          brand: "github",
          title: "Open source",
          body: "Apache-2.0. Use our cloud, or deploy to your own Cloudflare account.",
          items: [
            "Self-host with one command",
            "The same dashboard, API and CLI",
            "No lock-in",
          ],
        }),
      ),
    ),
  );
};
