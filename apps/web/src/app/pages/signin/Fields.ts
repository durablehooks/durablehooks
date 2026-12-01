/**
 * What the way in's screens draw alike: a labelled field of a form that is
 * read when it is submitted, the field for a code from a mail, a button
 * that reads as a link, and the lines that say what went wrong or what was
 * done. Each screen of the way in is a component of its own; these keep
 * them looking like one.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { textLink } from "#ui/centered";
import { inputVariants } from "#ui/input";
import { Hint, Label } from "#ui/label";

/** A field with its name above it, its input named `name`, required. */
export const Field = <Msg>(
  h: Html.H<Msg>,
  name: string,
  label: string,
  attrs: Record<string, string>,
  options: { readonly class?: string | undefined } = {},
) =>
  Label(h)
    .key(name)
    .children(
      label,
      h.input
        .class(
          inputVariants({
            size: "lg",
            class: cn("font-normal", options.class),
          }),
        )
        .attrs({ name, required: "", ...attrs }),
    );

/**
 * The six digits from a mail. A phone shows its number pad for it, and
 * offers the code from a mail or a message that has just arrived.
 */
export const CodeField = <Msg>(h: Html.H<Msg>, label = "Code") =>
  Field(
    h,
    "code",
    label,
    {
      type: "text",
      inputmode: "numeric",
      autocomplete: "one-time-code",
      pattern: "[0-9 ]*",
      maxlength: "7",
    },
    { class: cn("font-mono tracking-widest") },
  );

/** What was typed as a code, with any space taken out. */
export const digits = (typed: string): string => typed.replace(/\s+/g, "");

/** A button that reads as a link in the column's running text. */
export const TextButton = <Msg>(h: Html.H<Msg>, label: string, message: Msg) =>
  h.button
    .class(cn(textLink))
    .attr("type", "button")
    .on("click", message)
    .children(label);

/** What went wrong, read out as soon as it is shown. */
export const Problem = <Msg>(h: Html.H<Msg>, text: string) =>
  Hint(h, { tone: "destructive" }).attr("role", "alert").children(text);

/** What was done, read out politely. */
export const Done = <Msg>(h: Html.H<Msg>, text: string) =>
  Hint(h).attr("role", "status").children(text);
