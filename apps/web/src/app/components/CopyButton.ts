/**
 * A button that copies some text and says so for a moment. It keeps its own
 * "copied" state, so a screen puts one wherever something is worth copying
 * and thinks no more about it.
 */
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Redacted, Schema } from "effect";
import { cn } from "#lib/cn";
import { Button } from "#ui/button";
import * as Icons from "#ui/icons";
import { Clipboard } from "../services/Clipboard.ts";

/**
 * What a button copies: plain text, or a secret, which is redacted in the
 * message log and the devtools wherever it travels, as a prop and as the
 * copy Command's argument.
 */
const Copied = Schema.Union([Schema.String, Schema.Redacted(Schema.String)]);

export const CopyButtonMessage = UiSchema.TaggedEnum({
  ClickedCopy: {},
  CompletedCopyText: { copied: Schema.Boolean },
  CompletedWaitBeforeReset: {},
});

export class CopyText extends Command.Service<CopyText>()(
  "clipboard/CopyText",
  { args: { text: Copied }, success: CopyButtonMessage },
) {
  /** The copy, on whatever clipboard it is given: a test gives its own. */
  static readonly layerNoDeps = this.toLayer(
    Effect.gen(function* () {
      const clipboard = yield* Clipboard;
      return ({ text }) =>
        Effect.map(
          clipboard.write(
            Redacted.isRedacted(text) ? Redacted.value(text) : text,
          ),
          (copied) => CopyButtonMessage.CompletedCopyText({ copied }),
        );
    }),
  );

  static readonly layer = this.layerNoDeps.pipe(Layer.provide(Clipboard.layer));
}

/** How long the button says "Copied". A new copy starts the wait again. */
export const WaitBeforeReset = Command.make(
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
    text: Copied,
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
      ? Button(h, {
          variant: "ghost",
          size: "icon-sm",
          class: cn("size-5 text-faint-foreground"),
          onPress: CopyButtonMessage.ClickedCopy(),
        })
          .attr("aria-label", model.copied ? "Copied" : h.props.label)
          .children(icon)
      : Button(h, {
          variant: "outline",
          size: "sm",
          onPress: CopyButtonMessage.ClickedCopy(),
        })
          .attr("aria-label", h.props.label)
          .children(icon, model.copied ? "Copied" : caption);
  },
});

export const CopyButton = CopyButtonNoDeps.pipe(
  Component.provide(CopyText.layer),
);
