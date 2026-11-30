/**
 * A choice that narrows a list: the name of what it narrows by, and the
 * current choice, in one button that opens the choices. It keeps whether
 * it is open to itself and tells its screen only what was picked, so a
 * screen with three of them has no three sets of open and close to hold.
 * The dashboard's lists and the control plane's log both narrow with it.
 */
import { UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Select } from "@effect/ui-kit";
import { Schema } from "effect";
import { cn } from "#lib/cn";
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
  /** Another choice than the current one was picked. */
  Picked: { value: Schema.String },
});

const FilterMessage = UiSchema.TaggedEnum({
  RequestedOpenSelect: {},
  RequestedCloseSelect: {},
  PickedSelectChoice: { value: Schema.NullOr(Schema.String) },
});

export const Filter = Html.component({
  name: "Filter",
  props: Schema.Struct({
    /** What the list is narrowed by: "Source". */
    label: Schema.String,
    /**
     * The current choice. The empty string is the choice that narrows
     * nothing, and is drawn fainter than one that does.
     */
    value: Schema.String,
    choices: Schema.Array(
      Schema.Struct({ value: Schema.String, label: Schema.String }),
    ),
    /** What a narrow window can do without. */
    hideBelow: Schema.optional(Schema.Literals(["sm", "md"])),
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
  },
  view: (h, model) => {
    const { label, value, choices, hideBelow } = h.props;
    return Select(h, {
      props: {
        open: model.open,
        value,
        items: choices,
        // The choices drop under the button, as a menu's do.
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
          .class(
            cn(
              hideBelow === "sm" && "max-sm:hidden",
              hideBelow === "md" && "max-md:hidden",
            ),
          )
          .children(
            SelectTrigger(h, select, {
              size: "sm",
              class: cn("min-w-0 gap-1.5"),
            })
              .attr("aria-label", label)
              .children(
                h.span.class(cn("text-muted-foreground")).children(label),
                SelectValue(h, select, { class: cn("font-medium") }),
                SelectIcon(h, select),
              ),
            SelectPositioner(h, select).children(
              SelectPopup(h, select, { size: "sm" }).children(
                choices.map((choice) =>
                  SelectItem(h, select, { value: choice.value })
                    .key(choice.value)
                    .children(
                      SelectItemText(h, select).children(choice.label),
                      SelectItemIndicator(h, select, { value: choice.value }),
                    ),
                ),
              ),
            ),
          ),
    });
  },
});
