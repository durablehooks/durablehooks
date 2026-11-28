/**
 * What the content calls a mark, drawn: a brand's logo or a named icon,
 * and the name that goes with it. The lists of where webhooks can be sent
 * and where an alert goes are made of these.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { brands, type Mark } from "../Content.ts";
import { Icon } from "./Icon.ts";
import { Logo } from "./Logo.ts";

/** The name a mark goes by. */
export const emblemLabel = (mark: Mark): string =>
  "brand" in mark ? (mark.label ?? brands[mark.brand].name) : mark.label;

/**
 * The mark's drawing, `size` pixels square. `named: true` makes it an
 * image called by the mark's name, for where the name is not written
 * beside it.
 */
export const Emblem = <M>(
  h: Html.H<M>,
  mark: Mark,
  options: { readonly size: number; readonly named?: boolean | undefined },
) => {
  const label = options.named === true ? emblemLabel(mark) : undefined;
  return "brand" in mark
    ? Logo(h, { brand: mark.brand, size: options.size, label })
    : Icon(h, mark.icon, options.size)
        .attrs({
          role: label === undefined ? undefined : "img",
          "aria-label": label,
          "aria-hidden": label === undefined ? "true" : undefined,
        })
        .class(cn("shrink-0", mark.outbound === true && "text-outbound"));
};
