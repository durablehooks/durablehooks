/**
 * The frame of a screen: how wide it runs, and the head that names it.
 */
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

interface ClassOption {
  readonly class?: string | undefined;
}

/**
 * How wide a screen's content runs. `column` centres it, no wider than a
 * table reads well at, for a screen with the window to itself. Beside a
 * sidebar (`sidebar.ts`) the content starts at the sidebar's edge: `full`
 * runs it the whole width, for lists and figures, and `readable` keeps the
 * column's width, for forms and prose.
 */
export type PageWidth = "column" | "full" | "readable";

const widths: Record<PageWidth, string> = {
  column: "mx-auto max-w-page px-6",
  full: "px-8",
  readable: "max-w-page px-8",
};

/** A screen's content, as wide as `width` says: a centred column unless told. */
export const Page = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly width?: PageWidth | undefined } = {},
) =>
  h.div.class(
    cn(
      widths[options.width ?? "column"],
      "pt-6 pb-10 max-md:px-4 max-md:pt-5 max-md:pb-8",
      options.class,
    ),
  );

/**
 * A screen's title, a badge or two beside it, and what acts on the whole
 * screen, at the end of the row. The optional slots default to `never`, so
 * a head without them asks for no services.
 *
 * `meta` is a line of facts about the thing the screen shows (a request's
 * `POST /stripe`, "Created 3 Dec · 4 members"), never a description of the
 * screen or of the feature: a screen's head explains nothing.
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
    /** Facts about the thing, faint under the title. */
    readonly meta?: string | undefined;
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
          options.meta !== undefined &&
            h.p
              .class(cn("mt-0.5 text-muted-foreground"))
              .children(options.meta),
        ),
      h.span.class(cn("flex-1")),
      options.actions,
    );

/** A part of a screen with a heading of its own. */
export const Section = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.section.class(cn("mt-7 first:mt-0", options.class));

/**
 * A section's heading: a noun, with a badge or a count beside it, and what
 * acts on the section at the end of the row. `meta`, as on `PageHeader`,
 * is facts only (a window's dates, words with code in them); a section is
 * never described. Settings may give one short sentence there, and only
 * for a consequence a person cannot see.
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
    readonly meta?: D | string | undefined;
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
          options.meta !== undefined &&
            h.p
              .class(cn("mt-0.5 text-muted-foreground"))
              .children(options.meta),
        ),
      h.span.class(cn("flex-1")),
      options.actions,
    );
