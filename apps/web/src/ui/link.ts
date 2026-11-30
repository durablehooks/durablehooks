/**
 * A link inside a line of text or a table cell, where a row is not one
 * target: the name of the workspace an environment belongs to, a person in
 * a list of members. Underlined faintly, so it reads as a link without
 * shouting, and fully on hover.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

export const TextLink = <Msg>(
  h: Html.H<Msg>,
  options: { readonly href: string; readonly class?: string | undefined },
) =>
  h.a
    .attr("href", options.href)
    .class(
      cn(
        "text-foreground underline decoration-input underline-offset-3 transition-colors duration-150 hover:decoration-current",
        options.class,
      ),
    );
