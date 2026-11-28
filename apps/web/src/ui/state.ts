/**
 * What stands in the place of content that is not there: it is loading,
 * there is none, or it could not be read. A title, a line that says what
 * to do about it, and sometimes one action.
 */
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

interface ClassOption {
  readonly class?: string | undefined;
}

const frame = "px-5 py-9 text-center text-muted-foreground";

/** Shown while content is on its way. */
export const Loading = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & { readonly label?: string | undefined } = {},
) =>
  h.div
    .attrs({ "aria-busy": "true", "data-slot": "loading" })
    .class(cn(frame, options.class))
    .children(options.label ?? "Loading…");

/**
 * Nothing to show, or a failure. `alert: true` announces it to a screen
 * reader at once, for a failure the person did not ask for.
 */
export const State = <Msg, C extends View.Input<Msg, unknown> = never>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly title: string;
    readonly text?: string | undefined;
    readonly alert?: boolean | undefined;
    /** One button or link. */
    readonly action?: C | undefined;
  },
) =>
  h.div
    .attrs({
      role: options.alert === true ? "alert" : undefined,
      "data-slot": "state",
    })
    .class(cn(frame, options.class))
    .children(
      h.strong
        .class(cn("block font-medium text-foreground"))
        .children(options.title),
      options.text !== undefined &&
        h.p.class(cn("mx-auto mt-1 max-w-md")).children(options.text),
      options.action !== undefined &&
        h.div.class(cn("mt-3.5")).children(options.action),
    );

/** One quiet line where content would be: "The request had no body." */
export const Note = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.p.attr("data-slot", "note").class(cn(frame, options.class));
