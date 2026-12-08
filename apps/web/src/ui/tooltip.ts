/**
 * A tooltip: a few words that say why something is so, shown beside it on
 * hover and on keyboard focus. The parts of the kit's headless Tooltip,
 * each with a look, and the two ways a screen uses one without holding
 * anything of it:
 *
 * - `InfoTip`, a small ⓘ beside a label: `InfoTip(h, { key, props: { text } })`.
 * - `BadgeTip`, a badge (`#ui/badge`) whose word has a tooltip of its own:
 *   `BadgeTip(h, { key, props: { text: "Held", tip: "Failed its check" } })`.
 *
 * Each keeps whether it is open to itself, as a filter's chip does
 * (`#ui/filter`), so a screen drops one in and its Model holds nothing of
 * it. A tooltip explains why, never what: one that repeats its label is
 * noise, and what a person must know to act is never only in one, since a
 * touch screen shows it only when pressed.
 *
 * The kit places the popup in the top layer with a `style` attribute, which
 * the dashboard's and the control plane's policies allow; nothing here is
 * inline CSS of its own. Its text is the trigger's accessible description
 * (`describesTrigger`), so a screen reader hears it after the name.
 *
 * A screen that must hold a tooltip's state itself (one with markup of its
 * own) draws the kit's `Tooltip` with `TooltipPositioner` and
 * `TooltipPopup`, as `#ui/split`'s keys do.
 */
import type { Component } from "@effect/ui";
import { UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Tooltip } from "@effect/ui-kit";
import { Schema } from "effect";
import { cn } from "#lib/cn";
import { badgeVariants } from "#ui/badge";
import * as Icons from "#ui/icons";

/** What a `Tooltip`'s `view` closure receives. */
export type TooltipParts = Component.Headless.Parts<typeof Tooltip>;

interface ClassOption {
  readonly class?: string | undefined;
}

/**
 * The positioner is a manual popover, which a browser gives a border,
 * padding, a background and scrolling: those are taken off, and the popup
 * has the look.
 */
const positioner =
  "overflow-visible border-0 bg-transparent p-0 text-foreground outline-none";

const popup =
  "max-w-64 rounded-md border bg-popover px-2.5 py-1.5 text-xs leading-snug text-foreground shadow-float " +
  "text-pretty";

/** Places the popup beside its trigger. Put a `TooltipPopup` inside it. */
export const TooltipPositioner = <Msg>(
  h: Html.H<Msg>,
  tooltip: Pick<TooltipParts, "positioner">,
  options: ClassOption = {},
) => tooltip.positioner(h.div.class(cn(positioner, options.class)));

/** The box with the tooltip's words. */
export const TooltipPopup = <Msg>(
  h: Html.H<Msg>,
  tooltip: Pick<TooltipParts, "popup">,
  options: ClassOption = {},
) => tooltip.popup(h.div.class(cn(popup, options.class)));

/**
 * How a tooltip opens here: on hover after a short rest, at once on
 * keyboard focus, and on a press, so a touch screen can show it too. A
 * press does not close it (`closeOnClick: false`): leaving, Escape or a
 * press elsewhere do.
 */
export const tooltipProps = (open: boolean) => ({
  open,
  delay: 300,
  sideOffset: 6,
  closeOnClick: false,
  describesTrigger: true,
});

/** What each of the two says to itself. */
const TipMessage = UiSchema.TaggedEnum({
  RequestedOpenTip: {},
  RequestedCloseTip: {},
  PressedTrigger: {},
});

/**
 * A small ⓘ that shows `text` in a tooltip. Its accessible name is `label`
 * ("More information" unless given), and `text` its description. Put it
 * beside the label it explains, inside the label's row.
 */
export const InfoTip = Html.component({
  name: "InfoTip",
  props: Schema.Struct({
    /** Why, as a fragment with no full stop: "Resolves on the next successful delivery". */
    text: Schema.String,
    /** What the button is called: "About held requests". */
    label: Schema.optional(Schema.String),
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: TipMessage,
  // An open tooltip is not worth restoring with the page.
  restore: false,
}).make({
  init: () => ({ open: false }),
  update: {
    RequestedOpenTip: ($) => $.evolve({ open: true }),
    RequestedCloseTip: ($) => $.evolve({ open: false }),
    PressedTrigger: ($) => $.evolve({ open: true }),
  },
  view: (h, model) =>
    Tooltip(h, {
      props: tooltipProps(model.open),
      onEmit: {
        RequestedOpen: () => TipMessage.RequestedOpenTip(),
        RequestedClose: () => TipMessage.RequestedCloseTip(),
      },
      view: (tooltip) =>
        h.span
          .attr("data-slot", "info-tip")
          .class(cn("inline-flex align-middle"))
          .children(
            tooltip
              .trigger(
                h.button
                  .attrs({
                    type: "button",
                    "aria-label": h.props.label ?? "More information",
                  })
                  .class(
                    cn(
                      "inline-flex size-4.5 shrink-0 items-center justify-center rounded-full text-faint-foreground",
                      "transition-colors duration-150 hover:text-foreground data-[popup-open]:text-foreground",
                      "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
                    ),
                  ),
              )
              .on("click", TipMessage.PressedTrigger())
              .children(Icons.Info(h, 13)),
            TooltipPositioner(h, tooltip).children(
              TooltipPopup(h, tooltip).children(h.props.text),
            ),
          ),
    }),
});

/**
 * A badge whose word has a tooltip: the state, and why it is so
 * ("Held", "Failed its check in enforce mode"). Its accessible name is the
 * word, and the tooltip its description.
 */
export const BadgeTip = Html.component({
  name: "BadgeTip",
  props: Schema.Struct({
    /** The badge's word. */
    text: Schema.String,
    /** Why, as a fragment with no full stop. */
    tip: Schema.String,
    variant: Schema.optional(
      Schema.Literals([
        "outline",
        "count",
        "solid",
        "success",
        "warning",
        "destructive",
      ]),
    ),
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: TipMessage,
  restore: false,
}).make({
  init: () => ({ open: false }),
  update: {
    RequestedOpenTip: ($) => $.evolve({ open: true }),
    RequestedCloseTip: ($) => $.evolve({ open: false }),
    PressedTrigger: ($) => $.evolve({ open: true }),
  },
  view: (h, model) =>
    Tooltip(h, {
      props: tooltipProps(model.open),
      onEmit: {
        RequestedOpen: () => TipMessage.RequestedOpenTip(),
        RequestedClose: () => TipMessage.RequestedCloseTip(),
      },
      view: (tooltip) =>
        h.span.class(cn("inline-flex")).children(
          tooltip
            .trigger(
              h.button.attr("type", "button").class(
                badgeVariants({
                  variant: h.props.variant,
                  class: cn(
                    "cursor-default focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
                  ),
                }),
              ),
            )
            .on("click", TipMessage.PressedTrigger())
            .children(h.props.text),
          TooltipPositioner(h, tooltip).children(
            TooltipPopup(h, tooltip).children(h.props.tip),
          ),
        ),
    }),
});
