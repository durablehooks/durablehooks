/**
 * The marketing pages' scale: how wide the content runs, the bands a page
 * is cut into, and the heading, line and small label that open a band.
 * Every section of every page is laid out with these, so the pages keep
 * one rhythm.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

interface ClassOption {
  readonly class?: string | undefined;
}

/** The column the content sits in. */
export const Wrap = <M>(h: Html.H<M>, options: ClassOption = {}) =>
  h.div.class(cn("mx-auto w-full max-w-site px-7 max-sm:px-4", options.class));

/**
 * A band of a page, ruled off from the one above. `heading` is the id of
 * the element that names it. With an `id` it can be linked to, and stops
 * clear of the header when it is.
 */
export const Band = <M>(
  h: Html.H<M>,
  options: ClassOption & {
    readonly heading: string;
    readonly id?: string | undefined;
  },
) =>
  h.section
    .attrs({ id: options.id, "aria-labelledby": options.heading })
    .class(cn("scroll-mt-13 border-t py-18 max-md:py-13", options.class));

/** A band's heading. */
export const BandHeading = <M>(
  h: Html.H<M>,
  options: ClassOption & { readonly id: string },
) =>
  h.h2
    .attr("id", options.id)
    .class(
      cn(
        "mb-2.5 text-3xl font-semibold tracking-tight text-balance max-md:text-2xl",
        options.class,
      ),
    );

/** The line under a heading that says what the band is about. */
export const Lede = <M>(h: Html.H<M>, options: ClassOption = {}) =>
  h.p.class(
    cn("max-w-xl text-md leading-relaxed text-muted-foreground", options.class),
  );

const tones = {
  in: "text-inbound",
  out: "text-outbound",
  // The words run from one direction's colour to the other's; the icon,
  // which a gradient cannot fill, takes the first.
  both: "w-fit bg-linear-to-r from-inbound to-outbound bg-clip-text text-transparent [&_svg]:text-inbound",
  none: "text-faint-foreground",
} as const;

/** The small label above a heading, in its direction's colour. */
export const Kicker = <M>(
  h: Html.H<M>,
  options: ClassOption & {
    readonly tone?: keyof typeof tones | undefined;
  } = {},
) =>
  h.div.class(
    cn(
      "mb-2.5 flex items-center gap-1.5 font-mono text-2xs tracking-wider uppercase",
      tones[options.tone ?? "none"],
      options.class,
    ),
  );

/** The head of a page that is not the home page: its title, large. */
export const PageHead = <M>(h: Html.H<M>, options: ClassOption = {}) =>
  h.div.class(cn("pt-16 pb-9", options.class));

export const PageTitle = <M>(h: Html.H<M>, options: ClassOption = {}) =>
  h.h1.class(
    cn(
      "mb-3 text-4xl font-semibold tracking-tighter text-balance max-md:text-3xl",
      options.class,
    ),
  );

/** One or two buttons side by side, wrapping when there is no room. */
export const Actions = <M>(h: Html.H<M>, options: ClassOption = {}) =>
  h.div.class(cn("flex flex-wrap items-center gap-2.5", options.class));
