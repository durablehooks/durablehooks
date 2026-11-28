/**
 * Something that is shown once and matters while it is: an API key that
 * was just made, a code to compare with the one in a terminal. Set in the
 * monospaced face, in a frame of its own, so it reads as one thing to copy
 * or to check.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

interface ClassOption {
  readonly class?: string | undefined;
}

/** The frame around a secret and the button that copies it. */
export const Secret = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div.class(
    cn(
      "flex items-center gap-2 rounded-md border bg-background py-1.5 pr-1.5 pl-2.5 font-mono text-xs",
      options.class,
    ),
  );

/**
 * The secret itself. It breaks anywhere: a key has no spaces, and must
 * never run out of its frame. `data-slot="secret"` names it for a test.
 */
export const SecretValue = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.span
    .attr("data-slot", "secret")
    .class(cn("min-w-0 flex-1 wrap-anywhere select-all", options.class));

/**
 * A short code set large, for a person to compare by eye with another
 * copy of it. `data-slot="user-code"` names it for a test.
 */
export const UserCode = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.div
    .attr("data-slot", "user-code")
    .class(
      cn(
        "rounded-lg border bg-muted p-3.5 font-mono text-2xl font-medium tracking-[0.14em] text-foreground",
        options.class,
      ),
    );
