/**
 * How each Markdown node of a page's body looks: Effect UI's semantic
 * element for it (`Markdown.defaultViews`), with the kit's classes. A host
 * replaces any of them through `views.prose` on the layout.
 *
 * Headings and code blocks are not here: they need what the compiler
 * worked out (an id, tokens), so they are views of their own
 * (`Heading.ts`, `Code.ts`).
 *
 * Every block keeps a top margin and drops it when it comes first, so a
 * block lines up with the top of whatever it is in: the article, a list
 * item, a callout.
 */
import type { Markdown } from "@effect/ui/html";
import { cx } from "./cx.ts";

/** A prose view for every node but a heading and a code block. */
export type ProseViews<Msg> = Omit<
  Markdown.Views<Msg>,
  "Heading" | "CodeBlock"
>;

const alignments = {
  None: cx("text-left"),
  Left: cx("text-left"),
  Center: cx("text-center"),
  Right: cx("text-right"),
} as const;

export const proseViews = <Msg>(): ProseViews<Msg> => ({
  Text: (_h, { value }) => value,
  InlineCode: (h, { value }) =>
    h.code
      .class(cx("rounded-sm border bg-muted px-1 py-px font-mono text-sm"))
      .children(value),
  HardBreak: (h) => h.br,
  Emphasis: (h, _node, content) => h.em.children(content),
  Strong: (h, _node, content) =>
    h.strong.class(cx("font-semibold text-foreground")).children(content),
  Strikethrough: (h, _node, content) =>
    h.del.class(cx("text-muted-foreground")).children(content),
  Link: (h, { url, title }, content) =>
    h.a
      .attrs({
        href: url,
        title: title._tag === "Some" ? title.value : undefined,
      })
      .class(
        cx(
          "font-medium text-foreground underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground",
        ),
      )
      .children(content),
  Image: (h, { url, alt, title }) =>
    h.img
      .attrs({
        src: url,
        alt,
        title: title._tag === "Some" ? title.value : undefined,
        loading: "lazy",
      })
      .class(cx("mt-5 max-w-full rounded-lg border first:mt-0")),
  Paragraph: (h, _node, content) =>
    h.p.class(cx("mt-4 first:mt-0")).children(content),
  List: (h, { isOrdered, startNumber }, items) =>
    isOrdered
      ? h.ol
          .attr(
            "start",
            startNumber._tag === "Some" && startNumber.value !== 1
              ? String(startNumber.value)
              : undefined,
          )
          .class(
            cx(
              "mt-4 list-decimal space-y-1.5 pl-5 first:mt-0 marker:text-muted-foreground",
            ),
          )
          .children(items)
      : h.ul
          .class(
            cx(
              "mt-4 list-disc space-y-1.5 pl-5 first:mt-0 marker:text-muted-foreground",
            ),
          )
          .children(items),
  ListItem: (h, _node, blocks) => h.li.class(cx("pl-1")).children(blocks),
  Blockquote: (h, _node, blocks) =>
    h.blockquote
      .class(cx("mt-4 border-l-2 pl-4 text-muted-foreground first:mt-0"))
      .children(blocks),
  ThematicBreak: (h) => h.hr.class(cx("my-8 border-t")),
  Table: (h, _node, headerRow, bodyRows) =>
    // A wide table scrolls inside its frame, not the page.
    h.div
      .class(cx("mt-5 overflow-x-auto rounded-lg border first:mt-0"))
      .children(
        h.table
          .class(cx("w-full border-collapse text-sm"))
          .children(h.thead.children(headerRow), h.tbody.children(bodyRows)),
      ),
  TableRow: (h, _node, cells) =>
    h.tr.class(cx("border-b last:border-b-0")).children(cells),
  TableCell: (h, _node, content, alignment, isHeader) =>
    isHeader
      ? h.th
          .attr("scope", "col")
          .class(
            cx(
              "border-b bg-muted px-3 py-2 font-medium whitespace-nowrap text-muted-foreground",
              alignments[alignment],
            ),
          )
          .children(content)
      : h.td
          .class(cx("px-3 py-2 align-top", alignments[alignment]))
          .children(content),
});
