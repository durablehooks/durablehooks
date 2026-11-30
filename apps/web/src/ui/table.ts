/**
 * A table of records, in the frame a list screen shows it in. Rows are
 * compact, one line each, and a cell that runs long is cut with an
 * ellipsis instead of pushing its neighbours out.
 *
 * A row that leads somewhere holds one `RowLink`, which covers the whole
 * row: the row is one target for a pointer and one stop for a keyboard.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

interface ClassOption {
  readonly class?: string | undefined;
}

interface CellOptions extends ClassOption {
  /** Numbers and times line up at the end. */
  readonly align?: "start" | "end" | undefined;
  /** What a narrow window can do without: `md` goes first, then `sm`. */
  readonly hideBelow?: "sm" | "md" | undefined;
}

const hidden = {
  sm: "max-sm:hidden",
  md: "max-md:hidden",
} as const;

/** The bordered box around a table and what it shows in the table's place. */
export const TableFrame = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(cn("overflow-hidden rounded-lg border bg-card", options.class));

export const Table = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.table.class(cn("w-full border-collapse", options.class));

export const TableHeader = <Msg>(h: Html.H<Msg>) => h.thead;

export const TableBody = <Msg>(h: Html.H<Msg>) => h.tbody;

export const TableHead = <Msg>(h: Html.H<Msg>, options: CellOptions = {}) =>
  h.th.class(
    cn(
      "h-9 border-b bg-muted px-3 text-left text-xs font-normal whitespace-nowrap text-muted-foreground first:pl-4",
      options.align === "end" && "text-right",
      options.hideBelow !== undefined && hidden[options.hideBelow],
      options.class,
    ),
  );

export const TableRow = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & {
    /** The row holds a `RowLink`. */
    readonly link?: boolean | undefined;
    /**
     * Something in the row went wrong: a wash of the destructive colour and
     * a bar down its start. Say what in the row's words too.
     */
    readonly marked?: boolean | undefined;
  } = {},
) =>
  h.tr
    .attr("data-marked", options.marked === true ? "" : undefined)
    .class(
      cn(
        "group/row",
        options.link === true && "relative cursor-pointer hover:bg-muted",
        options.marked === true &&
          "bg-destructive/5 *:first:shadow-[inset_2px_0_0_var(--destructive)]",
        options.link === true &&
          options.marked === true &&
          "hover:bg-destructive/10",
        options.class,
      ),
    );

export const TableCell = <Msg>(h: Html.H<Msg>, options: CellOptions = {}) =>
  h.td.class(
    cn(
      "h-10.5 max-w-70 truncate border-b px-3 group-last/row:border-b-0 first:pl-4 max-md:max-w-48",
      options.align === "end" && "text-right",
      options.hideBelow !== undefined && hidden[options.hideBelow],
      options.class,
    ),
  );

/** The link of a row made with `link: true`. Its target is the row. */
export const RowLink = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly href: string },
) =>
  h.a
    .attrs({ href: options.href, "data-slot": "row-link" })
    .class(
      cn(
        "text-foreground no-underline after:absolute after:inset-0",
        options.class,
      ),
    );
