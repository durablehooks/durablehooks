/**
 * A card: a bordered surface that groups what belongs together, with an
 * optional head that names it. It is the frame of nearly everything a
 * screen shows that is not a table.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

interface ClassOption {
  readonly class?: string | undefined;
}

export const Card = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.section.class(
    cn("min-w-0 rounded-lg border bg-card text-foreground", options.class),
  );

/** The strip across the top: a `CardTitle`, and anything that acts on the card. */
export const CardHeader = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.header.class(
    cn("flex min-h-11 items-center gap-2.5 border-b px-4 py-2", options.class),
  );

export const CardTitle = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.h2.class(cn("text-sm font-semibold", options.class));

/** The card's content, with the card's padding. A list or a table goes straight in the card instead. */
export const CardContent = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("p-4", options.class));

/** One of several rows a card lists, each ruled off from the next. */
export const CardRow = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("border-b px-4 py-3.5 last:border-b-0", options.class));

/** The strip along the bottom: what orders or pages the content. */
export const CardFooter = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.footer.class(
    cn(
      "flex items-center gap-2 rounded-b-lg border-t bg-muted py-2.5 pr-3 pl-4 text-xs text-muted-foreground",
      options.class,
    ),
  );
