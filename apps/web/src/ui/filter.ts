/**
 * One filter of a list's filter bar (`#ui/filter-bar`), drawn as a chip:
 * the name of what it narrows by and the current choice, in one button that
 * opens the choices. A chip at its default narrows nothing and is quiet; one
 * set away from it is filled, and has a × that returns it to the default.
 *
 * It keeps whether it is open to itself and tells its screen only what was
 * picked (the × is a pick of the default), so a screen with three of them
 * has no three sets of open and close to hold, and a screen handles the ×
 * exactly as it handles choosing the default from the list.
 */
import { UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Select } from "@effect/ui-kit";
import { Schema } from "effect";
import { cn } from "#lib/cn";
import * as Icons from "#ui/icons";
import {
  SelectIcon,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectPopup,
  SelectPositioner,
  SelectTrigger,
  SelectValue,
} from "#ui/select";

export const FilterEvents = UiSchema.TaggedEnum({
  /** Another choice than the current one was picked, or the × pressed. */
  Picked: { value: Schema.String },
});

const FilterMessage = UiSchema.TaggedEnum({
  RequestedOpenSelect: {},
  RequestedCloseSelect: {},
  PickedSelectChoice: { value: Schema.NullOr(Schema.String) },
  PressedRemove: {},
});

/** The look of a chip, filled while it narrows the list. */
export const chipClass = (narrowed: boolean): string =>
  cn(
    "inline-flex h-7 max-w-full min-w-0 items-center rounded-full border text-xs leading-none",
    narrowed ? "border-border bg-muted" : "border-input bg-background",
  );

/**
 * The chip's button that opens its choices draws no ring of its own: the
 * whole chip is ringed while it has keyboard focus, so the ring is the
 * chip's shape and not its left part's.
 */
const ringedChip =
  "outline-offset-2 has-[>[data-slot=filter-trigger]:focus-visible]:outline-2 has-[>[data-slot=filter-trigger]:focus-visible]:outline-ring";

/** The × at the end of a filled chip. Give it an `aria-label`. */
export const removeClass = cn(
  "mr-0.5 inline-flex size-5.5 shrink-0 items-center justify-center rounded-full text-muted-foreground no-underline",
  "transition-colors duration-150 hover:bg-accent hover:text-foreground",
);

/** What a × is called, for a filter named `label`. */
export const removeLabel = (label: string): string =>
  `Remove the ${label} filter`;

export const Filter = Html.component({
  name: "Filter",
  props: Schema.Struct({
    /** What the list is narrowed by: "Source". */
    label: Schema.String,
    /** The current choice. */
    value: Schema.String,
    /**
     * The choice that narrows nothing, or narrows as the list does when
     * nobody chose (the canary's "Wrong"). The empty string when left out.
     */
    defaultValue: Schema.optional(Schema.String),
    choices: Schema.Array(
      Schema.Struct({
        value: Schema.String,
        label: Schema.String,
        /** How many the choice would list, shown faintly beside it: "40". */
        count: Schema.optional(Schema.String),
      }),
    ),
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: FilterMessage,
  events: FilterEvents,
  // An open list of choices is not worth restoring with the page.
  restore: false,
}).make({
  init: () => ({ open: false }),
  update: {
    RequestedOpenSelect: ($) => $.evolve({ open: true }),
    RequestedCloseSelect: ($) => $.evolve({ open: false }),
    PickedSelectChoice: ($, { value }) =>
      value === null || value === $.props.value
        ? $.evolve({ open: false })
        : $.evolve({ open: false }).emit(FilterEvents.Picked({ value })),
    PressedRemove: ($) => {
      const value = $.props.defaultValue ?? "";
      return value === $.props.value
        ? $.model
        : $.evolve({ open: false }).emit(FilterEvents.Picked({ value }));
    },
  },
  view: (h, model) => {
    const { label, value, choices } = h.props;
    const narrowed = value !== (h.props.defaultValue ?? "");
    const count = choices.find((choice) => choice.value === value)?.count;
    const faint = (text: string) => [
      // A space of its own, so it is read "Failed 40".
      " ",
      h.span.class(cn("font-normal text-faint-foreground")).children(text),
    ];
    return Select(h, {
      props: {
        open: model.open,
        value,
        items: choices.map((choice) => ({
          value: choice.value,
          label: choice.label,
        })),
        // The choices drop under the chip, as a menu's do.
        alignItemWithTrigger: false,
        align: "start",
        sideOffset: 4,
        // The page stays as it is behind the choices: it can be scrolled,
        // and nothing shifts when the list opens.
        modal: false,
      },
      onEmit: {
        RequestedOpen: () => FilterMessage.RequestedOpenSelect(),
        RequestedClose: () => FilterMessage.RequestedCloseSelect(),
        Picked: ({ value: picked }) =>
          FilterMessage.PickedSelectChoice({
            value: typeof picked === "string" ? picked : null,
          }),
        Settled: () => undefined,
      },
      view: (select) =>
        h.div
          .attr("data-slot", "filter")
          .attr("data-narrowed", narrowed ? "" : undefined)
          .class(cn(chipClass(narrowed), ringedChip))
          .children(
            SelectTrigger(h, select, {
              size: "sm",
              class: cn(
                "h-full min-w-0 gap-1 rounded-full border-0 bg-transparent pl-2.5 shadow-none focus-visible:outline-none",
                narrowed ? "pr-1" : "pr-1.5",
              ),
            })
              .attr("aria-label", label)
              .attr("data-slot", "filter-trigger")
              .children(
                h.span.class(cn("text-muted-foreground")).children(label),
                " ",
                SelectValue(h, select, {
                  class: cn(narrowed && "font-medium"),
                }),
                count !== undefined && faint(count),
                // A filled chip has the × instead: what it does is plain.
                !narrowed && SelectIcon(h, select, { class: cn("mx-0.5") }),
              ),
            narrowed &&
              h.button
                .attrs({ type: "button", "aria-label": removeLabel(label) })
                .class(removeClass)
                .on("click", FilterMessage.PressedRemove())
                .children(Icons.X(h, 12)),
            SelectPositioner(h, select).children(
              SelectPopup(h, select, { size: "sm" }).children(
                choices.map((choice) =>
                  SelectItem(h, select, { value: choice.value })
                    .key(choice.value)
                    .children(
                      SelectItemText(h, select).children(
                        choice.label,
                        choice.count !== undefined && faint(choice.count),
                      ),
                      SelectItemIndicator(h, select, { value: choice.value }),
                    ),
                ),
              ),
            ),
          ),
    });
  },
});
