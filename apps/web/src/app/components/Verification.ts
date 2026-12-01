/**
 * How every screen shows a verdict (docs/signatures.md, "The dashboard"):
 * the mark a request's row carries, the mark of a test event, the check
 * step by step, and why a check failed with what to do about it. The
 * request's Verification card and a test event's result on a source's
 * screen draw a check with the same pieces, so the two read alike.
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
  ChecklistDetail,
  ChecklistFacts,
  ChecklistItem,
  ChecklistTitle,
} from "#ui/checklist";
import { Code } from "#ui/code";
import * as Icons from "#ui/icons";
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
      title: "A test event, sent from Durablehooks, not by the provider.",
      "data-slot": "test-event",
    })
    .children(Icons.Flask(h, 10), "Test");

/** Text that may name commands in backticks, with those set as code. */
export const Said = <M>(h: Html.H<M>, text: string) =>
  Verdict.pieces(text).map((piece, index) =>
    piece.code ? Code(h).key(String(index)).children(piece.text) : piece.text,
  );

/** Every step of a check, each passed or not, with what it found. */
export const CheckSteps = <M>(
  h: Html.H<M>,
  check: Check,
  options: { readonly class?: string | undefined } = {},
) =>
  Checklist(h, { label: "The check, step by step", class: options.class })
    .attr("data-slot", "check-steps")
    .children(
      Verdict.stepsOf(check).map((step, index) =>
        ChecklistItem(h, { passed: step.passed })
          .key(String(index))
          .children(
            ChecklistTitle(h, { title: step.title, passed: step.passed }),
            ChecklistDetail(h).children(step.detail),
            step.facts.length > 0 && ChecklistFacts(h, { facts: step.facts }),
          ),
      ),
    );

/**
 * Why a check failed, and what to do about it: the reason, as the
 * signatures context says it, the provider's hint, and the remedy.
 */
export const Reason = <M>(
  h: Html.H<M>,
  reason: FailureReason,
  scheme: string,
  options: {
    readonly class?: string | undefined;
    /** Whether it is held, so checking it again is worth saying. */
    readonly held?: boolean | undefined;
  } = {},
) => {
  const hint = Verdict.hintOf(reason, scheme);
  return h.div
    .attrs({ "data-slot": "reason", "data-reason": reason._tag })
    .class(
      cn(
        "rounded-md border border-destructive/30 bg-destructive/5 px-3.5 py-3",
        options.class,
      ),
    )
    .children(
      h.p
        .class(cn("font-medium text-foreground"))
        .children(Verdict.reasonText(reason, scheme)),
      hint !== undefined &&
        h.p.class(cn("mt-1 text-muted-foreground")).children(Said(h, hint)),
      h.p
        .class(cn("mt-2 text-foreground"))
        .children(
          h.span.class(cn("font-medium")).children("What to do: "),
          Verdict.remedy(reason, scheme, options.held ?? true),
        ),
    );
};
