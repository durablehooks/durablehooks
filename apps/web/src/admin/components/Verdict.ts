/**
 * Where one of the canary's checks stands, as a dot and a word, the same
 * on its list, its event and each step: right is quiet, open is a ring
 * that has not closed, wrong is the destructive colour. The dot never says
 * it alone.
 */
import type { CanaryVerdict } from "@durablehooks/api/Canary";
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Dot, Status } from "#ui/status";

const marks = {
  right: { tone: "success", word: "Right", text: cn("text-muted-foreground") },
  open: { tone: "warning", word: "Open", text: cn("text-muted-foreground") },
  wrong: {
    tone: "destructive",
    word: "Wrong",
    text: cn("font-medium text-destructive"),
  },
} as const;

export const VerdictMark = <M>(
  h: Html.H<M>,
  verdict: CanaryVerdict,
  options: { readonly class?: string | undefined } = {},
) => {
  const mark = marks[verdict];
  return Status(h, { class: cn(mark.text, options.class) })
    .attr("data-verdict", verdict)
    .children(Dot(h, { tone: mark.tone }), mark.word);
};
