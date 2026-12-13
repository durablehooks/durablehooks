/**
 * The one filter bar every list has, in the dashboard and the control plane
 * alike, so a list is narrowed the same way wherever it is: one row that
 * wraps, with a search field first when the list has one (`FilterSearch`),
 * then a chip per filter (`Filter` from `#ui/filter`, or `RemovableFilter`
 * for one that only a link sets), then what acts on the list as a whole at
 * the end of the row (`FilterActions`).
 *
 * Every filter is shown as a chip, quiet at its default: no list has more
 * than four, so none is put away behind an "add a filter" menu.
 *
 * What narrows a list is in the address, and this knows nothing of it: a
 * screen gives each part the choice the address holds and turns what a
 * part reports into a new address.
 */
import type { View } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { chipClass, removeClass, removeLabel } from "#ui/filter";
import { Kbd } from "#ui/code";
import * as Icons from "#ui/icons";
import { InputGroup, InputIcon } from "#ui/input";

interface ClassOption {
  readonly class?: string | undefined;
}

/** The row. Its children are, in order, a search, the chips and the actions. */
export const FilterBar = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .attrs({ role: "group", "aria-label": "Filters" })
    .class(cn("mb-3 flex flex-wrap items-center gap-2", options.class));

/** What acts on the whole list, at the end of the row. */
export const FilterActions = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("ml-auto flex items-center gap-2", options.class));

/** A reference to a list's search field, for a shortcut to focus it. */
export const filterSearchRef = (name: string) => Html.ref(name, "input");
export type FilterSearchRef = ReturnType<typeof filterSearchRef>;

/**
 * The search field, first in the row and taking the room the chips leave.
 * What it narrows by is in the address, so the screen gives what the
 * address holds, and is told what was sent when the form is.
 *
 * The form is read when it is sent, like every form here, and keyed by the
 * text it starts from: when the address changes under it (Back, a link), a
 * new form starts from the new text. Enter sends it; a reader is told there
 * is a button too.
 */
export const FilterSearch = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & {
    /** What the field asks for, read by a screen reader. */
    readonly label: string;
    readonly placeholder: string;
    /** The text the list is narrowed by now, if any. */
    readonly value: string | undefined;
    /** The address of the list without the text, when there is some. */
    readonly clear: string | null;
    readonly onSubmit: (text: string) => Msg;
    /** For a shortcut that focuses it, and its name to a screen reader. */
    readonly ref?: FilterSearchRef | undefined;
    readonly keyshortcuts?: string | undefined;
  },
) =>
  h.form
    .key(`search:${options.value ?? ""}`)
    .attrs({ role: "search", "aria-label": options.label })
    .attr("data-slot", "search-form")
    .class(cn("max-w-130 min-w-56 flex-1 basis-72", options.class))
    .on("submit", ({ entries }) =>
      options.onSubmit(entries.find(([name]) => name === "q")?.[1] ?? ""),
    )
    .children(
      InputGroup(h, { class: cn("h-7.5 shadow-none") }).children(
        InputIcon(h).children(Icons.Search(h)),
        (options.ref === undefined ? h.input : h.input.ref(options.ref))
          .class(
            cn(
              "min-w-0 flex-1 px-2 text-[13px] outline-none placeholder:text-faint-foreground",
            ),
          )
          .attrs({
            "aria-keyshortcuts": options.keyshortcuts,
            name: "q",
            type: "search",
            value: options.value ?? "",
            placeholder: options.placeholder,
            "aria-label": options.label,
            autocomplete: "off",
            spellcheck: "false",
            enterkeyhint: "search",
          }),
        options.keyshortcuts &&
          options.clear === null &&
          Kbd(h, { class: cn("mr-2 shrink-0 max-md:hidden") })
            .attr("aria-hidden", "true")
            .children("⌘K"),
        options.clear !== null &&
          h.a
            .class(
              cn(
                "mr-1 inline-flex size-5.5 shrink-0 items-center justify-center rounded-sm text-muted-foreground",
                "transition-colors duration-150 hover:bg-accent hover:text-foreground",
              ),
            )
            .attrs({ href: options.clear, "aria-label": "Clear the search" })
            .children(Icons.X(h, 13)),
      ),
      h.button.class(cn("sr-only")).attr("type", "submit").children("Search"),
    );

/**
 * A chip for a filter that has no list of choices, only a value a link
 * set (the Log narrowed to one thing): drawn filled, as any chip that
 * narrows, with its × a link to the list without it.
 */
export const RemovableFilter = <Msg, C extends View.Input<Msg, unknown>>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly label: string;
    readonly value: C;
    /** The address of the list without this filter. */
    readonly remove: string;
  },
) =>
  h.span.class(cn(chipClass(true), "gap-1 pl-2.5", options.class)).children(
    h.span.class(cn("shrink-0 text-muted-foreground")).children(options.label),
    " ",
    h.span.class(cn("min-w-0 truncate font-medium")).children(options.value),
    h.a
      .class(removeClass)
      .attrs({ href: options.remove, "aria-label": removeLabel(options.label) })
      .children(Icons.X(h, 12)),
  );
