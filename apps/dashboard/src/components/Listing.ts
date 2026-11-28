/**
 * What the lists share: a control that narrows one, and the row of links
 * under it that pages through it.
 */
import type { Html } from "@effect/ui/html";
import * as Icons from "./Icons.ts";

/**
 * A choice that narrows a list, drawn as the mockup's chip around the
 * browser's own select, so it works with a keyboard and a screen reader
 * as any select does.
 */
export const Chip = <M>(
  h: Html.H<M>,
  options: {
    readonly label: string;
    readonly value: string;
    readonly choices: ReadonlyArray<{
      readonly value: string;
      readonly label: string;
    }>;
    readonly onChange: (value: string) => M;
    readonly className?: string;
  },
) =>
  h.label.class("chip", options.className).children(
    options.label,
    h.select
      .attr("aria-label", options.label)
      .value(options.value)
      .on("change", ({ value }) => options.onChange(value))
      .children(
        options.choices.map((choice) =>
          h.option
            .key(choice.value)
            .attr("value", choice.value)
            .children(choice.label),
        ),
      ),
    Icons.Down(h),
  );

/**
 * The foot of a list: what order it is in, and links to its newest page
 * and the next older one. A list is read from the newest back, so "newer"
 * is always the start.
 */
export const Pager = <M>(
  h: Html.H<M>,
  options: {
    /** The address of the first page, when this is not it. */
    readonly newest: string | null;
    /** The address of the next page, when there is one. */
    readonly older: string | null;
  },
) =>
  h.div
    .class("foot")
    .children(
      h.span.children("Newest first"),
      h.span.class("spacer"),
      options.newest === null
        ? h.span
            .class("btn sm")
            .attr("aria-disabled", "true")
            .children("Newest")
        : h.a.class("btn sm").attr("href", options.newest).children("Newest"),
      options.older === null
        ? h.span.class("btn sm").attr("aria-disabled", "true").children("Older")
        : h.a.class("btn sm").attr("href", options.older).children("Older"),
    );
