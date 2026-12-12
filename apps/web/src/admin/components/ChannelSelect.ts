/**
 * A drop-down of Slack channels: its name above it, with what the channel
 * carries in a tooltip beside the name, the channels by name, a private
 * one marked, and one the app is not in shown with why it cannot be
 * picked. It keeps whether it is open to itself and tells its
 * screen only what was picked, as `#ui/filter` does, so the Settings
 * screen holds no open and close for each channel.
 *
 * The popup drops under the trigger and stops at its height, scrolling:
 * a workspace can have a thousand channels.
 */
import { UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Select } from "@effect/ui-kit";
import { Schema } from "effect";
import { cn } from "#lib/cn";
import { Badge } from "#ui/badge";
import { InfoTip } from "#ui/tooltip";
import {
  SelectIcon,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectLabel,
  SelectPopup,
  SelectPositioner,
  SelectTrigger,
  SelectValue,
} from "#ui/select";
import { ChannelOption } from "../domain/Slack.ts";

export const ChannelSelectEvents = UiSchema.TaggedEnum({
  /** Another channel than the current one was picked. */
  Picked: { value: Schema.String },
});

const ChannelSelectMessage = UiSchema.TaggedEnum({
  RequestedOpenSelect: {},
  RequestedCloseSelect: {},
  PickedSelectChoice: { value: Schema.NullOr(Schema.String) },
});

export const ChannelSelect = Html.component({
  name: "ChannelSelect",
  props: Schema.Struct({
    /** What the channel is for: "Usage". */
    label: Schema.String,
    /** What it carries, beside the name: "Sign-ups and milestones". */
    tip: Schema.String,
    /** The channel shown, `""` for none. */
    value: Schema.String,
    /** What the trigger says while none is picked. */
    placeholder: Schema.String,
    options: Schema.Array(ChannelOption),
    /** The server refused the channel shown. */
    invalid: Schema.Boolean,
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: ChannelSelectMessage,
  events: ChannelSelectEvents,
  // An open list of channels is not worth restoring with the page.
  restore: false,
}).make({
  init: () => ({ open: false }),
  update: {
    RequestedOpenSelect: ($) => $.evolve({ open: true }),
    RequestedCloseSelect: ($) => $.evolve({ open: false }),
    PickedSelectChoice: ($, { value }) => {
      const option = $.props.options.find((each) => each.value === value);
      return value === null ||
        value === $.props.value ||
        option === undefined ||
        option.disabled
        ? $.evolve({ open: false })
        : $.evolve({ open: false }).emit(ChannelSelectEvents.Picked({ value }));
    },
  },
  view: (h, model) => {
    const { label, tip, value, placeholder, options, invalid } = h.props;
    return Select(h, {
      props: {
        open: model.open,
        value,
        placeholder,
        items: options.map((option) => ({
          value: option.value,
          label: option.label,
          disabled: option.disabled,
        })),
        alignItemWithTrigger: false,
        align: "start",
        sideOffset: 4,
        modal: false,
      },
      onEmit: {
        RequestedOpen: () => ChannelSelectMessage.RequestedOpenSelect(),
        RequestedClose: () => ChannelSelectMessage.RequestedCloseSelect(),
        Picked: ({ value: picked }) =>
          ChannelSelectMessage.PickedSelectChoice({
            value: typeof picked === "string" ? picked : null,
          }),
        Settled: () => undefined,
      },
      view: (select) =>
        h.div
          .class(cn("min-w-0"))
          .attr("data-slot", "channel-select")
          .children(
            // The tooltip is beside the name, not in it, so the drop-down
            // is named by the name alone.
            h.div.class(cn("mb-1.5 flex items-center gap-1")).children(
              SelectLabel(h, select, { class: cn("mb-0") }).children(label),
              InfoTip(h, {
                key: "tip",
                props: { text: tip, label: `About ${label.toLowerCase()}` },
              }),
            ),
            SelectTrigger(h, select, {
              class: cn("w-full min-w-0", invalid && "border-destructive"),
            })
              .attr("aria-invalid", invalid ? "true" : undefined)
              .children(SelectValue(h, select), SelectIcon(h, select)),
            SelectPositioner(h, select).children(
              SelectPopup(h, select).children(
                options.map((option) =>
                  SelectItem(h, select, { value: option.value })
                    .key(option.value)
                    .attr("data-channel", option.value)
                    .children(
                      SelectItemText(h, select).children(option.label),
                      option.private &&
                        Badge(h)
                          .attr("data-slot", "private")
                          .children("Private"),
                      option.note !== null &&
                        h.span
                          .class(cn("text-xs text-muted-foreground"))
                          .attr("data-slot", "note")
                          .children(option.note),
                      SelectItemIndicator(h, select, { value: option.value }),
                    ),
                ),
              ),
            ),
          ),
    });
  },
});
