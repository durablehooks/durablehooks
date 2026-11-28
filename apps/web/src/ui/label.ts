/**
 * The name of a form control, above it. A form that is read when it is
 * submitted pairs this with a plain `input` in `inputVariants()`; a form
 * that validates as it goes uses the kit's `Field` instead.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

/** A `label` that wraps its control: the name on one line, the control under it. */
export const Label = <Msg>(
  h: Html.H<Msg>,
  options: { readonly class?: string | undefined } = {},
) =>
  h.label.class(
    cn("flex min-w-0 flex-col gap-1.5 text-sm font-medium", options.class),
  );

/** A line under a control that says what it is for, or what went wrong. */
export const Hint = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly tone?: "muted" | "destructive" | undefined;
    readonly class?: string | undefined;
  } = {},
) =>
  h.p.class(
    cn(
      "text-xs",
      options.tone === "destructive"
        ? "text-destructive"
        : "text-muted-foreground",
      options.class,
    ),
  );
