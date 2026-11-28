/**
 * A remark set apart from the text around it: a note, a tip, a warning or
 * a danger. Each tone has a colour of its own, `--docs-callout-<tone>`,
 * drawn down its left edge and, faintly, under it. The text stays in the
 * text's colour, whatever the tone, so a pale tone such as yellow is never
 * asked to carry words. The label is the tone's name, or the callout's
 * title when it has one, so the kind of remark is said in words and not by
 * colour alone.
 */
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import type { Tone } from "../Islands.ts";
import { cx } from "./cx.ts";

const tones = {
  note: {
    label: "Note",
    frame: cx(
      "border-docs-callout-note/30 border-l-docs-callout-note bg-docs-callout-note/5",
    ),
  },
  tip: {
    label: "Tip",
    frame: cx(
      "border-docs-callout-tip/30 border-l-docs-callout-tip bg-docs-callout-tip/5",
    ),
  },
  warning: {
    label: "Warning",
    frame: cx(
      "border-docs-callout-warning/30 border-l-docs-callout-warning bg-docs-callout-warning/5",
    ),
  },
  danger: {
    label: "Danger",
    frame: cx(
      "border-docs-callout-danger/30 border-l-docs-callout-danger bg-docs-callout-danger/5",
    ),
  },
} as const satisfies Record<Tone, unknown>;

export const Callout = <Msg, C extends View.Input<Msg, unknown>>(
  h: Html.H<Msg>,
  options: {
    readonly tone: Tone;
    readonly title?: string | undefined;
    readonly children: C;
    readonly class?: string | undefined;
  },
) => {
  const tone = tones[options.tone];
  return h.div
    .attrs({ role: "note", "data-tone": options.tone })
    .class(
      cx(
        "mt-5 rounded-lg border border-l-4 px-4 py-3 first:mt-0",
        tone.frame,
        options.class,
      ),
    )
    .children(
      h.p
        .class(cx("mb-1 text-sm font-semibold text-foreground"))
        .children(options.title ?? tone.label),
      h.div.children(options.children),
    );
};
