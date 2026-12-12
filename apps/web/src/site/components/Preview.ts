/**
 * A small picture of the product: a few lines as the dashboard would show
 * them, in a frame cut off at the bottom as if there were more below. A
 * feature tile has one under its text.
 *
 * The lines are data (`Line` and `Part` in `Content.ts`), drawn with the
 * component library's own dot and badge, so a picture of the
 * product looks like the product.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Badge } from "#ui/badge";
import * as Icons from "#ui/icons";
import { Dot, type Tone } from "#ui/status";
import type { DotState, Line, Part } from "../Content.ts";
import { Emblem } from "./Emblem.ts";

const dotTones: Readonly<Record<DotState, Tone>> = {
  delivered: "success",
  pending: "warning",
  failed: "destructive",
  none: "none",
};

const PreviewPart = <M>(h: Html.H<M>, part: Part) => {
  switch (part._) {
    case "bold":
      return h.b.class(cn("font-medium")).children(part.text);
    case "text":
      return h.span.children(part.text);
    case "clip":
      return h.span
        .class(cn("truncate text-muted-foreground", part.mono && "font-mono"))
        .children(part.text);
    case "faint":
      return h.span
        .class(cn("truncate text-faint-foreground", part.mono && "font-mono"))
        .children(part.text);
    case "tag":
      return Badge(h, { class: cn(part.mono && "font-mono") }).children(
        part.text,
      );
    case "dot":
      return Dot(h, { tone: dotTones[part.state] });
    case "arrow":
      return Icons.ShortArrow(h).class(cn("shrink-0 text-input"));
    case "spacer":
      return h.span.class(cn("flex-1"));
    case "marks":
      return h.span
        .class(cn("inline-flex items-center gap-2"))
        .children(
          part.marks.map((mark, index) =>
            Emblem(h, mark, { size: 15, named: true }).key(String(index)),
          ),
        );
  }
};

/** One line of a picture: a row of the dashboard, 34 pixels high. */
export const PreviewRow = <M>(
  h: Html.H<M>,
  options: { readonly class?: string | undefined } = {},
) =>
  h.div.class(
    cn(
      "flex h-8.5 min-w-0 items-center gap-2 border-b px-3 whitespace-nowrap",
      options.class,
    ),
  );

/** A line of the content, drawn part by part. */
export const PreviewLine = <M>(h: Html.H<M>, line: Line) =>
  PreviewRow(h).children(
    line.parts.map((part, index) => PreviewPart(h, part).key(String(index))),
  );

/** The frame a tile's picture sits in, at the foot of the tile. */
export const Preview = <M>(
  h: Html.H<M>,
  options: { readonly class?: string | undefined } = {},
) =>
  h.div.class(
    cn(
      "relative mt-auto h-31 overflow-hidden rounded-t-lg border border-b-0 bg-muted text-xs",
      options.class,
    ),
  );
