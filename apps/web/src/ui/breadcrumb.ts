/**
 * Where a screen sits under the one it was opened from: a link back, a
 * slash, and the name of what is shown.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

interface ClassOption {
  readonly class?: string | undefined;
}

export const Breadcrumb = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.nav
    .attr("aria-label", "Breadcrumb")
    .class(
      cn(
        "mb-3.5 flex items-center gap-1.5 text-muted-foreground",
        options.class,
      ),
    );

/** A screen above this one. */
export const BreadcrumbLink = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly href: string },
) =>
  h.a
    .attr("href", options.href)
    .class(
      cn(
        "text-muted-foreground no-underline transition-colors duration-150 hover:text-foreground",
        options.class,
      ),
    );

/** The slash between two steps. */
export const BreadcrumbSeparator = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption = {},
) =>
  h.span
    .attr("aria-hidden", "true")
    .class(cn("text-faint-foreground", options.class))
    .children("/");

/** The screen being shown. */
export const BreadcrumbCurrent = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption = {},
) =>
  h.span
    .attr("aria-current", "page")
    .class(cn("min-w-0 truncate font-medium text-foreground", options.class));
