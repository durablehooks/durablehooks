/**
 * A heading in a page's body, with the id the compiler gave it. Its text
 * is a link to itself, so a reader can copy the address of a section
 * without a script, and it stops clear of a sticky header when it is
 * scrolled to (`docs-anchor`, in `styles.css`).
 */
import type { View } from "@effect/ui";
import type { Html, Markdown } from "@effect/ui/html";
import { cx } from "./cx.ts";

export interface HeadingOptions<Msg, C extends View.Input<Msg, unknown>> {
  readonly level: Exclude<Markdown.HeadingLevel, 1>;
  readonly id: string;
  readonly children: C;
  readonly class?: string | undefined;
}

const sizes = {
  2: cx("mt-12 mb-3 text-xl font-semibold tracking-tight"),
  3: cx("mt-8 mb-2 text-lg font-semibold tracking-tight"),
  4: cx("mt-6 mb-2 text-base font-semibold"),
  5: cx("mt-6 mb-2 text-sm font-semibold"),
  6: cx("mt-6 mb-2 text-sm font-semibold text-muted-foreground"),
} as const;

export const Heading = <Msg, C extends View.Input<Msg, unknown>>(
  h: Html.H<Msg>,
  options: HeadingOptions<Msg, C>,
) =>
  // One builder type for the six: `children` on a union of builders asks
  // for `unknown`.
  (h[`h${options.level}`] as typeof h.h2)
    .attr("id", options.id)
    .class(
      cx(
        "docs-anchor text-foreground first:mt-0",
        sizes[options.level],
        options.class,
      ),
    )
    .children(
      h.a
        .attr("href", `#${options.id}`)
        .class(cx("text-inherit no-underline"))
        .children(options.children),
    );
