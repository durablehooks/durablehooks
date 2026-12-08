/**
 * How every screen shows a verdict (docs/signatures.md, "The dashboard"):
 * the mark a request's row carries, the mark of a test event, the check
 * step by step, a line each, and why a check failed, with what to do
 * about it behind an ⓘ. The request's Verify card and a test event's
 * result on a source's screen draw a check with the same pieces, so the
 * two read alike.
 *
 * View functions: what they say is `domain/Verdict.ts`'s, the look is the
 * component library's.
 */
import type { Check } from "@durablehooks/signatures/domain/Check";
import type { FailureReason } from "@durablehooks/signatures/domain/FailureReason";
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { Badge, type BadgeVariant } from "#ui/badge";
import {
  Checklist,
  ChecklistFacts,
  ChecklistItem,
  ChecklistTitle,
} from "#ui/checklist";
import * as Icons from "#ui/icons";
import { InfoTip } from "#ui/tooltip";
import * as Verdict from "../domain/Verdict.ts";

const markVariants: Readonly<Record<Verdict.Mark, BadgeVariant>> = {
  verified: "success",
  held: "destructive",
  delivered: "warning",
};

/**
 * A verdict's mark, as a badge with its word and, for a pointer, what it
 * means. Nothing for a request not checked.
 */
export const VerdictMark = <M>(
  h: Html.H<M>,
  verification: Verdict.Verdict | null,
  options: { readonly class?: string | undefined } = {},
) => {
  const mark = Verdict.markOf(verification);
  return (
    mark !== null &&
    Badge(h, { variant: markVariants[mark], class: options.class })
      .attrs({ title: Verdict.markTitles[mark], "data-verdict": mark })
      .children(
        mark === "verified" ? Icons.Check(h, 10) : Icons.Cross(h, 10),
        Verdict.markLabels[mark],
      )
  );
};

/** The mark of a test event, sent from the dashboard or `dh trigger`. */
export const TestMark = <M>(
  h: Html.H<M>,
  options: { readonly class?: string | undefined } = {},
) =>
  Badge(h, { class: options.class })
    .attrs({
      title: "Signed and sent by Durablehooks, not the provider",
      "data-slot": "test-event",
    })
    .children(Icons.Flask(h, 10), "Test");

/**
 * Every step of a check, each passed or not: one line each, its short name
 * and what it found beside it, and under a step that compares times, the
 * times.
 */
export const CheckSteps = <M>(
  h: Html.H<M>,
  check: Check,
  options: { readonly class?: string | undefined } = {},
) =>
  Checklist(h, { label: "The check, step by step", class: options.class })
    .attr("data-slot", "check-steps")
    .children(
      Verdict.stepsOf(check).map((step, index) =>
        ChecklistItem(h, { passed: step.passed, class: cn("pb-2.5") })
          .key(String(index))
          .children(
            ChecklistTitle(h, {
              title: step.title,
              passed: step.passed,
              class: cn("flex-wrap gap-x-2 gap-y-0"),
            }).children(
              step.detail !== "" &&
                h.span
                  .attr("data-slot", "step-detail")
                  .class(cn("min-w-0 text-xs text-muted-foreground"))
                  .children(step.detail),
            ),
            step.facts.length > 0 && ChecklistFacts(h, { facts: step.facts }),
          ),
      ),
    );

/**
 * Why a check failed, as the signatures context says it, with what the
 * provider is known to do and what to do about it behind an ⓘ beside it.
 */
export const Reason = <M>(
  h: Html.H<M>,
  reason: FailureReason,
  scheme: string,
  options: {
    readonly class?: string | undefined;
    /** Whether it is held. What to do is the same either way. */
    readonly held?: boolean | undefined;
  } = {},
) =>
  h.div
    .attrs({ "data-slot": "reason", "data-reason": reason._tag })
    .class(cn("flex items-start gap-1", options.class))
    .children(
      h.span.class(cn("min-w-0")).children(Verdict.reasonText(reason, scheme)),
      InfoTip(h, {
        key: "reason-tip",
        props: {
          text: Verdict.reasonTip(reason, scheme),
          label: "What to do",
        },
      }),
    );
