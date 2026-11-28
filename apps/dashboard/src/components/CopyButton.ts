/**
 * A button that copies some text and says so for a moment. It keeps its own
 * "copied" state, so a screen puts one wherever something is worth copying
 * and thinks no more about it.
 */
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { Clipboard } from "../services/Clipboard.ts";
import * as Icons from "./Icons.ts";

export const CopyButtonMessage = UiSchema.TaggedEnum({
  ClickedCopy: {},
  CompletedCopyText: { copied: Schema.Boolean },
  CompletedWaitBeforeReset: {},
});

export class CopyText extends Command.Service<CopyText>()(
  "clipboard/CopyText",
  { args: { text: Schema.String }, success: CopyButtonMessage },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const clipboard = yield* Clipboard;
      return ({ text }) =>
        Effect.map(clipboard.write(text), (copied) =>
          CopyButtonMessage.CompletedCopyText({ copied }),
        );
    }),
  ).pipe(Layer.provide(Clipboard.layer));
}

/** How long the button says "Copied". A new copy starts the wait again. */
const WaitBeforeReset = Command.make(
  "clipboard/WaitBeforeReset",
  { mode: "switch" },
  () =>
    Effect.as(
      Effect.sleep("2 seconds"),
      CopyButtonMessage.CompletedWaitBeforeReset(),
    ),
);

export const CopyButtonNoDeps = Html.component({
  name: "CopyButton",
  props: Schema.Struct({
    text: Schema.String,
    /** What is copied, for a screen reader: "Copy the identifier". */
    label: Schema.String,
    /** Words to show beside the icon. Without them the button is the icon. */
    caption: Schema.optional(Schema.String),
  }),
  model: Schema.Struct({ copied: Schema.Boolean }),
  message: CopyButtonMessage,
  // What was copied a moment ago is not worth keeping in history.
  restore: false,
}).make({
  init: () => ({ copied: false }),
  update: {
    ClickedCopy: ($) => $.run(CopyText.make({ text: $.props.text })),
    CompletedCopyText: ($, { copied }) =>
      copied ? $.evolve({ copied: true }).run(WaitBeforeReset.make()) : $.model,
    CompletedWaitBeforeReset: ($) => $.evolve({ copied: false }),
  },
  view: (h, model) => {
    const icon = model.copied ? Icons.Check(h, 13) : Icons.Copy(h, 13);
    const { caption } = h.props;
    return caption === undefined
      ? h.button
          .class("icon-btn")
          .attrs({
            type: "button",
            "aria-label": model.copied ? "Copied" : h.props.label,
          })
          .on("click", CopyButtonMessage.ClickedCopy())
          .children(icon)
      : h.button
          .class("btn")
          .attrs({ type: "button", "aria-label": h.props.label })
          .on("click", CopyButtonMessage.ClickedCopy())
          .children(icon, model.copied ? "Copied" : caption);
  },
});

export const CopyButton = CopyButtonNoDeps.pipe(
  Component.provide(CopyText.layer),
);
