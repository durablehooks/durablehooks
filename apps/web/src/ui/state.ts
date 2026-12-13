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

/** Reserve the shape of the missing content without adding focus targets. */
export type LoadingShape = "section" | "table" | "overview" | "detail" | "form";

export const Loading = <Msg>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly label?: string;
    readonly shape?: LoadingShape;
  } = {},
) => {
  const line = (width: string) =>
    h.span.class(cn("block h-3 rounded bg-border/70", width));
  const rows = () =>
    Array.from({ length: 5 }, (_, index) =>
      h.div
        .key(String(index))
        .attr("data-slot", "skeleton-row")
        .class(cn("flex h-11 items-center gap-6 border-t px-4"))
        .children(
          line(index % 2 === 0 ? "w-1/3" : "w-1/4"),
          line("ml-auto w-1/6 max-sm:hidden"),
          line("w-1/5"),
        ),
    );
  const section = () =>
    h.div
      .class(cn("space-y-3 p-4"))
      .children(line("w-1/3"), line("w-3/4"), line("w-1/2"));
  const content = () => {
    switch (options.shape) {
      case "table":
        return h.div.children(
          h.div
            .class(cn("flex h-9 items-center bg-muted px-4"))
            .children(line("w-20")),
          rows(),
        );
      case "overview":
        return h.div
          .class(cn("space-y-4"))
          .children(
            h.div
              .class(
                cn(
                  "grid grid-cols-4 gap-px overflow-hidden rounded-lg border bg-border max-md:grid-cols-2",
                ),
              )
              .children(
                Array.from({ length: 4 }, (_, index) =>
                  h.div
                    .key(String(index))
                    .class(cn("space-y-2 bg-card p-4"))
                    .children(line("w-2/3"), line("h-6 w-1/3"), line("w-1/2")),
                ),
              ),
            h.div
              .class(cn("h-56 rounded-lg border bg-card p-4"))
              .children(line("w-24"), line("mt-6 h-36 w-full bg-muted")),
          );
      case "detail":
        return h.div
          .class(cn("space-y-4"))
          .children(
            line("h-6 w-1/3"),
            h.div
              .class(cn("rounded-lg border bg-card"))
              .children(section(), rows()),
          );
      case "form":
        return h.div
          .class(cn("mx-auto w-full max-w-85 space-y-4"))
          .children(
            line("mx-auto h-6 w-1/2"),
            line("h-10"),
            line("h-10"),
            line("h-10"),
          );
      default:
        return section();
    }
  };
  return h.div
    .attrs({ "aria-busy": "true", "data-slot": "loading" })
    .class(cn(options.class))
    .children(
      h.span.class(cn("sr-only")).children(options.label ?? "Loading…"),
      h.div
        .attr("aria-hidden", "true")
        .class(cn("motion-safe:animate-skeleton"))
        .children(content()),
    );
};

/**
 * Nothing to show, or a failure. `alert: true` announces it to a screen
 * reader at once, for a failure the person did not ask for. An `icon`,
 * drawn in a quiet tile above the title, marks a screen's own empty state
 * (nothing has come yet) apart from a list's (nothing matches).
 */
export const State = <
  Msg,
  C extends View.Input<Msg, unknown> = never,
  I extends View.Input<Msg, unknown> = never,
>(
  h: Html.H<Msg>,
  options: ClassOption & {
    readonly title: string;
    readonly text?: string | undefined;
    readonly alert?: boolean | undefined;
    /** One button or link. */
    readonly action?: C | undefined;
    /** An icon above the title: decoration, hidden from a screen reader. */
    readonly icon?: I | undefined;
  },
) =>
  h.div
    .attrs({
      role: options.alert === true ? "alert" : undefined,
      "data-slot": "state",
    })
    .class(cn(frame, options.class))
    .children(
      options.icon !== undefined &&
        h.span
          .attr("aria-hidden", "true")
          .class(
            cn(
              "mx-auto mb-3 grid size-9 place-items-center rounded-lg border bg-muted text-muted-foreground",
            ),
          )
          .children(options.icon),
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
