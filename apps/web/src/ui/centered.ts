/**
 * A screen that is one thing in the middle of the window: the way in, a
 * code to approve, a page that is not there. The mark, a title, a line
 * under it, and whatever the screen asks of the person, in a narrow
 * column.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Mark } from "#ui/logo";

interface ClassOption {
  readonly class?: string | undefined;
}

/**
 * The window and the column in its middle. Its children are the column's:
 * a `CenteredMark` first, then a title, a text and the rest.
 */
export const Centered = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .class(cn("w-full max-w-85 text-center", options.class))
    .forward((column) =>
      h.main
        .class(
          cn(
            "grid min-h-screen place-items-center px-5 py-8",
            // A wash of light from the top, so the column does not float on nothing.
            "bg-[radial-gradient(circle_at_50%_0,var(--muted),var(--background)_60%)]",
          ),
        )
        .children(column),
    );

/** The mark, above everything else in the column. */
export const CenteredMark = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  Mark(h, { size: "lg", class: cn("mx-auto mb-5", options.class) });

export const CenteredTitle = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.h1.class(
    cn(
      "mb-1.5 text-[22px] leading-tight font-semibold tracking-tight",
      options.class,
    ),
  );

/** The line under the title: what this is, or what to do. */
export const CenteredText = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.p.class(cn("mb-6 text-muted-foreground", options.class));

/**
 * The column's buttons and fields, each as wide as the column and one
 * under the other.
 */
export const CenteredActions = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption = {},
) => h.div.class(cn("flex flex-col gap-2.5 *:w-full", options.class));

/** Small print at the foot of the column. */
export const CenteredNote = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.p.class(
    cn("mt-5.5 text-xs leading-relaxed text-faint-foreground", options.class),
  );

/** The classes of a button that reads as a link in the column's running text. */
export const textLink =
  "cursor-pointer text-muted-foreground underline underline-offset-2 transition-colors duration-150 hover:text-foreground";

/**
 * A rule across the column with a word in its middle, such as "or",
 * between two ways of doing one thing.
 */
export const CenteredDivider = <Msg>(
  h: Html.H<Msg>,
  word: string,
  options: ClassOption = {},
) =>
  h.div
    .class(
      cn(
        "my-4 flex items-center gap-3 text-xs text-faint-foreground",
        "before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border",
        options.class,
      ),
    )
    .children(word);
