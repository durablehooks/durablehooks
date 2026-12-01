/**
 * The frame of a screen: how wide it runs, and the head that names it.
 */
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

interface ClassOption {
  readonly class?: string | undefined;
}

/** A screen's content, centred and no wider than a table reads well at. */
export const Page = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(
    cn(
      "mx-auto max-w-page px-6 pt-6 pb-10 max-md:px-4 max-md:pt-5 max-md:pb-8",
      options.class,
    ),
  );

/**
 * A screen's title, the line under it, and what acts on the whole screen,
 * which sits at the end of the row. The optional slots default to `never`,
 * so a head without them asks for no services.
 */
export const PageHeader = <
  Msg,
  T extends View.Input<Msg, unknown>,
  C extends View.Input<Msg, unknown> = never,
  B extends View.Input<Msg, unknown> = never,
>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly title: T;
    /** A badge or two beside the title, which say what kind of thing it names. */
    readonly beside?: B | undefined;
    readonly description?: string | undefined;
    readonly actions?: C | undefined;
  },
) =>
  h.div
    .class(cn("mb-4.5 flex flex-wrap items-center gap-2.5", options.class))
    .children(
      h.div
        .class(cn("min-w-0"))
        .children(
          h.div
            .class(cn("flex min-w-0 items-center gap-2.5"))
            .children(
              h.h1
                .class(cn("truncate text-xl font-semibold tracking-tight"))
                .children(options.title),
              options.beside,
            ),
          options.description !== undefined &&
            h.p
              .class(cn("mt-0.5 text-muted-foreground"))
              .children(options.description),
        ),
      h.span.class(cn("flex-1")),
      options.actions,
    );

/** A part of a screen with a heading of its own. */
export const Section = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.section.class(cn("mt-7 first:mt-0", options.class));

/**
 * A section's heading, with a badge beside it if it says what kind of
 * thing the section holds, a line under it (words, or words with code in
 * them), and what acts on the section at the end of the row.
 */
export const SectionHeader = <
  Msg,
  C extends View.Input<Msg, unknown> = never,
  B extends View.Input<Msg, unknown> = never,
  D extends View.Input<Msg, unknown> = never,
>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly title: string;
    readonly beside?: B | undefined;
    readonly description?: D | string | undefined;
    readonly actions?: C | undefined;
  },
) =>
  h.div
    .class(cn("mb-3 flex flex-wrap items-center gap-2.5", options.class))
    .children(
      h.div
        .class(cn("min-w-0"))
        .children(
          h.div
            .class(cn("flex items-center gap-2"))
            .children(
              h.h2.class(cn("text-md font-semibold")).children(options.title),
              options.beside,
            ),
          options.description !== undefined &&
            h.p
              .class(cn("mt-0.5 text-muted-foreground"))
              .children(options.description),
        ),
      h.span.class(cn("flex-1")),
      options.actions,
    );
