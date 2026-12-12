/**
 * The row of logos under the hero: the providers whose webhooks people
 * most often receive, each in its own colour.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import {
  brands,
  providers,
  providersHeading,
  providersNote,
} from "../../Content.ts";
import { Wrap } from "../../components/Layout.ts";
import { Logo } from "../../components/Logo.ts";

export const Providers = <M>(h: Html.H<M>) =>
  h.div.class(cn("border-t pt-5.5 pb-6 text-center")).children(
    Wrap(h).children(
      h.p
        .class(
          cn(
            "mb-3.5 font-mono text-2xs tracking-wider text-faint-foreground uppercase",
          ),
        )
        .children(providersHeading),
      h.p
        .class(cn("mx-auto mb-6 max-w-2xl text-balance text-muted-foreground"))
        .children(providersNote),
      h.ul
        .class(cn("flex flex-wrap justify-center gap-x-6.5 gap-y-3"))
        .children(
          providers.map((key) =>
            h.li
              .key(key)
              .class(
                cn(
                  "inline-flex items-center gap-2 text-base font-medium whitespace-nowrap text-muted-foreground",
                ),
              )
              .children(Logo(h, { brand: key, size: 17 }), brands[key].name),
          ),
        ),
    ),
  );
