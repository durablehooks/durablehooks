/**
 * A small picture of the product: a few lines as the dashboard would show
 * them, in a frame cut off at the bottom as if there were more below. A
 * feature tile has one under its text, and the customer portal's picture
 * is made of the same lines.
 *
 * The lines are data (`Line` and `Part` in `Content.ts`), drawn with the
 * component library's own dot, badge and button, so a picture of the
 * product looks like the product.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Badge } from "#ui/badge";
import { buttonVariants } from "#ui/button";
import * as Icons from "#ui/icons";
import { Dot, type Tone } from "#ui/status";
import type { DotState, Line, Part } from "../Content.ts";
import { Emblem } from "./Emblem.ts";
import { Icon } from "./Icon.ts";

const dotTones: Readonly<Record<DotState, Tone>> = {
  delivered: "success",
  pending: "warning",
  failed: "destructive",
  none: "none",
};

/** How long each bar of the trace is, and where it starts. */
const bars = {
  1: "w-4.5",
  2: "ml-4.5 w-9",
  3: "ml-10.5 w-24",
} as const;

/**
 * Something that looks like a button and is not one: it is part of a
 * picture, so it is a `span`, which nothing can focus or press.
 */
export const PictureButton = <M>(
  h: Html.H<M>,
  options: { readonly primary?: boolean | undefined } = {},
) =>
  h.span.class(
    buttonVariants({
      variant: options.primary === true ? "default" : "outline",
      size: "sm",
      class: cn("pointer-events-none h-6 px-2"),
    }),
  );

const PreviewPart = <M>(h: Html.H<M>, part: Part, off: boolean) => {
  switch (part._) {
    case "bold":
      return h.b.class(cn("font-medium")).children(part.text);
    case "text":
      return h.span.children(part.text);
    case "clip":
      return h.span
        .class(
          cn(
            "truncate",
            off
              ? "text-faint-foreground line-through"
              : "text-muted-foreground",
            part.mono && "font-mono",
          ),
        )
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
    case "button":
      return PictureButton(h, { primary: part.primary }).children(
        part.icon !== undefined && Icon(h, part.icon, 12),
        part.text,
      );
    case "label":
      return h.span
        .class(cn("w-14.5 shrink-0 text-muted-foreground"))
        .children(part.text);
    case "bar":
      return h.span.class(
        cn(
          "block h-1.5 shrink-0 rounded-full bg-faint-foreground",
          bars[part.step],
        ),
      );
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
  PreviewRow(h, {
    class: cn(line.off === true && "text-faint-foreground"),
  }).children(
    line.parts.map((part, index) =>
      PreviewPart(h, part, line.off === true).key(String(index)),
    ),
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
