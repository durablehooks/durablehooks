/**
 * The question the control plane asks before it changes something: what
 * will happen, in plain words, and why the operator is doing it. Every
 * change an operator makes is written to the operator log with the reason
 * they give, so each screen that changes something asks through this, the
 * same way.
 *
 * It is the kit's AlertDialog with the library's look, holding a form of
 * one field. The reason is read from the form when it is submitted, as the
 * dashboard's forms are, and never kept in the Model while it is typed. A
 * screen keeps only which thing it is asking about, and gives `open`, the
 * words, and the messages for an answer and for a cancel.
 *
 * Focus starts on the answer that changes nothing when a reason is
 * optional, so a stray Enter does nothing; on the field when one is
 * required, since there is nothing to do but write it.
 */
import type { Html } from "@effect/ui/html";
import { AlertDialog } from "@effect/ui-kit";
import { cn } from "#lib/cn";
import {
  AlertDialogBackdrop,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertDialogViewport,
} from "#ui/alert-dialog";
import { Button, buttonVariants } from "#ui/button";
import { inputVariants } from "#ui/input";
import { Hint, Label } from "#ui/label";

/** The longest reason the operator log keeps (`Reason` in the contract). */
export const maxReasonLength = 500;

/** A reason as the form gives it: trimmed, and `undefined` when empty. */
export const reasonOf = (
  entries: ReadonlyArray<readonly [string, string]>,
): string | undefined => {
  const text = (entries.find(([name]) => name === "reason")?.[1] ?? "").trim();
  return text === "" ? undefined : text;
};

export const ReasonDialog = <Msg>(
  h: Html.H<Msg>,
  options: {
    /** Names it among the screen's dialogs, when it has several. */
    readonly key: string;
    readonly open: boolean;
    readonly title: string;
    /** What will happen, and what will not. */
    readonly description: string;
    /** The words of the button that does it: "Stop sign-up". */
    readonly confirm: string;
    /** Whether the reason must be given. The log takes one either way. */
    readonly reason: "optional" | "required";
    /** Red, for what cannot be undone or takes something away. */
    readonly destructive?: boolean | undefined;
    /** While the change is being made. */
    readonly busy?: boolean | undefined;
    /** What went wrong the last time it was tried, if anything. */
    readonly error?: string | null | undefined;
    /** The form was sent, with the reason, if one was given. */
    readonly onSubmit: (reason: string | undefined) => Msg;
    /** The operator said no, pressed Escape, or closed it. */
    readonly onCancel: Msg;
  },
) => {
  const required = options.reason === "required";
  return AlertDialog(h, {
    key: options.key,
    props: { open: options.open },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => options.onCancel,
      Settled: () => undefined,
    },
    view: (alertDialog) => {
      const field = h.input
        .class(inputVariants({ class: "font-normal" }))
        .attrs({
          name: "reason",
          type: "text",
          maxlength: String(maxReasonLength),
          autocomplete: "off",
          required: required ? "" : undefined,
          placeholder: required ? undefined : "Optional",
        });
      const cancel = alertDialog.close(
        h.button
          .attr("type", "button")
          .class(buttonVariants({ variant: "outline" })),
      );
      return h.div.children(
        alertDialog.portal(h.dialog)?.children(
          // The question is asked of the thing in the screen's Model. Once
          // it is answered there is nothing to name, so the dialog goes at
          // once instead of fading out with another title.
          AlertDialogBackdrop(h, alertDialog, {
            class: "data-[ending-style]:transition-none",
          }),
          AlertDialogViewport(h, alertDialog).children(
            AlertDialogPopup(h, alertDialog, {
              class: "data-[ending-style]:transition-none",
            }).children(
              h.form
                .attr("data-slot", "reason-form")
                .class(cn("flex flex-col gap-4"))
                .on("submit", ({ entries }) =>
                  options.onSubmit(reasonOf(entries)),
                )
                .children(
                  AlertDialogHeader(h).children(
                    AlertDialogTitle(h, alertDialog).children(options.title),
                    AlertDialogDescription(h, alertDialog).children(
                      options.description,
                    ),
                  ),
                  Label(h).children(
                    required ? "Reason" : "Reason, for the log",
                    required ? alertDialog.initialFocus(field) : field,
                  ),
                  options.error !== null &&
                    options.error !== undefined &&
                    Hint(h, { tone: "destructive" })
                      .attr("role", "alert")
                      .children(options.error),
                  AlertDialogFooter(h).children(
                    (required
                      ? cancel
                      : alertDialog.initialFocus(cancel)
                    ).children("Cancel"),
                    Button(h, {
                      variant:
                        options.destructive === true
                          ? "destructive"
                          : "default",
                      loading: options.busy === true,
                      props: { type: "submit" },
                    }).children(options.confirm),
                  ),
                ),
            ),
          ),
        ),
      );
    },
  });
};
