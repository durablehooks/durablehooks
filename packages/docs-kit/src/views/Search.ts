/**
 * The search control and its dialog. Both are drawn here, as views a host
 * can replace, and brought to life by the docs script
 * (`client/docs.ts`), which finds them by their `data-docs-*` attributes:
 *
 * - `[data-docs-search-open]`: a button that opens the search. It is
 *   rendered `hidden`, and the script shows it, so a page read without the
 *   script has no control that does nothing.
 * - `dialog[data-docs-search]`, with `data-index` the address of the
 *   search index. Inside: the input (`[data-docs-search-input]`), the list
 *   of results (`[data-docs-search-results]`), the line that says how many
 *   (`[data-docs-search-status]`), and one result to copy for each
 *   (`[data-docs-search-result]`, an `a` inside a `hidden` element), with
 *   `[data-docs-result-page]`, `[data-docs-result-heading]` and
 *   `[data-docs-result-excerpt]` for the script to fill.
 *
 * The input is a combobox over the list, as WAI-ARIA's pattern has it: the
 * script keeps `aria-expanded` and `aria-activedescendant` true to what is
 * shown and chosen, and marks the chosen result `aria-selected`.
 */
import type { Html } from "@effect/ui/html";
import { cx } from "./cx.ts";

/** The ids the dialog gives its parts, which no heading takes. */
export const searchIds = {
  input: "docs-search-input",
  results: "docs-search-results",
  status: "docs-search-status",
} as const;

/**
 * What makes a button open the search: rendered hidden, for the script to
 * show. A host that draws its own button gives it these.
 */
export const searchOpenAttributes = {
  type: "button",
  hidden: "",
  "data-docs-search-open": "",
  "aria-haspopup": "dialog",
  "aria-keyshortcuts": "Control+K Meta+K /",
} as const;

export const SearchButton = <Msg>(
  h: Html.H<Msg>,
  options: { readonly class?: string | undefined } = {},
) =>
  h.button
    .attrs(searchOpenAttributes)
    .class(
      cx(
        "flex h-8 w-full items-center gap-2 rounded-md border bg-background px-2.5 text-sm text-muted-foreground transition-colors hover:border-ring hover:text-foreground",
        options.class,
      ),
    )
    .children(
      h.span.class(cx("flex-1 text-left")).children("Search"),
      h.kbd
        .attr("aria-hidden", "true")
        .class(cx("rounded-sm border px-1 font-mono text-xs"))
        .children("/"),
    );

export const SearchDialog = <Msg>(
  h: Html.H<Msg>,
  options: {
    /** The address of the search index, `buildIndex`'s output as JSON. */
    readonly index: string;
    readonly class?: string | undefined;
  },
) =>
  h.dialog
    .attrs({
      "data-docs-search": "",
      "data-index": options.index,
      "aria-label": "Search the docs",
    })
    .class(
      cx(
        "docs-dialog mx-auto mt-20 w-full max-w-xl overflow-hidden rounded-xl border bg-background p-0 text-foreground shadow-lg max-sm:mt-4 max-sm:max-w-none max-sm:w-auto max-sm:mx-3",
        options.class,
      ),
    )
    .children(
      h.div.class(cx("flex items-center gap-2 border-b px-4")).children(
        h.label
          .attr("for", searchIds.input)
          .class(cx("sr-only"))
          .children("Search the docs"),
        h.input
          .attrs({
            id: searchIds.input,
            type: "text",
            enterkeyhint: "go",
            role: "combobox",
            autocomplete: "off",
            spellcheck: "false",
            placeholder: "Search the docs",
            "aria-autocomplete": "list",
            "aria-expanded": "false",
            "aria-controls": searchIds.results,
            "data-docs-search-input": "",
          })
          .class(
            cx(
              "h-12 min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground",
            ),
          ),
        h.kbd
          .attr("aria-hidden", "true")
          .class(
            cx(
              "rounded-sm border px-1 font-mono text-xs text-muted-foreground",
            ),
          )
          .children("Esc"),
      ),
      h.ul
        .attrs({
          id: searchIds.results,
          role: "listbox",
          "aria-label": "Results",
          "data-docs-search-results": "",
        })
        .class(cx("max-h-96 overflow-y-auto p-2 empty:hidden")),
      h.p
        .attrs({
          id: searchIds.status,
          role: "status",
          "data-docs-search-status": "",
        })
        .class(cx("border-t px-4 py-2 text-xs text-muted-foreground")),
      h.div.attr("hidden", "").children(
        h.a
          .attr("data-docs-search-result", "")
          .class(
            cx(
              "docs-result block rounded-md px-3 py-2 text-foreground no-underline",
            ),
          )
          .children(
            h.span
              .class(cx("block text-sm font-medium"))
              .children(
                h.span.attr("data-docs-result-page", ""),
                h.span
                  .attr("data-docs-result-heading", "")
                  .class(cx("text-muted-foreground")),
              ),
            h.span
              .attr("data-docs-result-excerpt", "")
              .class(cx("mt-0.5 block text-xs text-muted-foreground")),
          ),
      ),
    );
