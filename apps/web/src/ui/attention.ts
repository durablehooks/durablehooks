/**
 * What needs a person, said at the top of a screen before anything else:
 * a mark, a line that names it ("billing is failing"), a sentence that says
 * what is known, and the actions that deal with it. Several stack, the one
 * that most needs a person first; the screen decides the order.
 *
 * It knows nothing of what it is about: the dashboard says a failing
 * destination with it, the control plane a canary that stopped. A
 * destination's issue (its failures grouped and kept) is one more action
 * beside the others: "Open issue".
 */
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import * as Icons from "#ui/icons";

const tones = {
  /** Not working now, or lost: a person should act. */
  destructive: {
    frame: "border-destructive/30 bg-destructive/5",
    mark: "bg-destructive/10 text-destructive",
  },
  /** Worth a look: not as usual, and not broken. */
  warning: {
    frame: "border-warning/40 bg-warning/10",
    mark: "bg-warning/15 text-warning",
  },
} as const;

export type AttentionTone = keyof typeof tones;

export const AttentionBanner = <
  Msg,
  T extends View.Input<Msg, unknown> = never,
  A extends View.Input<Msg, unknown> = never,
>(
  h: Html.H<Msg>,
  options: {
    readonly tone?: AttentionTone | undefined;
    /** What needs a person, in a few words. */
    readonly title: string;
    /** What is known of it, in a sentence or two. */
    readonly text?: T | undefined;
    /** The links or buttons that deal with it. */
    readonly actions?: A | undefined;
    readonly class?: string | undefined;
  },
) => {
  const tone = tones[options.tone ?? "destructive"];
  return h.section
    .attr("data-slot", "attention")
    .attr("aria-label", options.title)
    .class(
      cn(
        "flex flex-wrap items-center gap-x-4 gap-y-3 rounded-lg border px-4 py-3.5 text-foreground",
        tone.frame,
        options.class,
      ),
    )
    .children(
      h.span
        .class(
          cn(
            "grid size-9 shrink-0 place-items-center rounded-full max-sm:hidden",
            tone.mark,
          ),
        )
        .children(Icons.TriangleAlert(h, 17)),
      h.div
        .class(cn("min-w-0 flex-1 basis-80"))
        .children(
          h.div.class(cn("font-semibold")).children(options.title),
          options.text !== undefined &&
            h.div.class(cn("text-muted-foreground")).children(options.text),
        ),
      options.actions !== undefined &&
        h.div
          .class(cn("flex flex-wrap items-center gap-2"))
          .children(options.actions),
    );
};

/** A stack of `AttentionBanner`s, the first most in need. */
export const AttentionList = <Msg>(
  h: Html.H<Msg>,
  options: { readonly class?: string | undefined } = {},
) =>
  h.div
    .attr("data-slot", "attention-list")
    .class(cn("mb-4 flex flex-col gap-2", options.class));
