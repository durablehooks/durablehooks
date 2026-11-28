/**
 * Text a machine wrote or will read: an identifier, an address, a body, a
 * command. Set in the monospaced face, a step smaller than the text around
 * it.
 */
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";

interface ClassOption {
  readonly class?: string | undefined;
}

/** A few characters of it, in a line of text. */
export const Code = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.code.class(cn("font-mono text-xs", options.class));

/** A block of it, which scrolls when it is wider or longer than its frame. */
export const CodeBlock = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.pre.class(
    cn(
      "max-h-160 overflow-auto px-4 py-3.5 font-mono text-xs leading-relaxed",
      options.class,
    ),
  );

/** The colours of the parts of a JSON body, by what the part is. */
export const syntax = {
  key: "text-code-key",
  string: "text-code-string",
  number: "text-code-number",
  punctuation: "text-faint-foreground",
} as const;

/** An HTTP method, before the path it was sent to. */
export const Method = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.span.class(
    cn(
      "mr-2 font-mono text-2xs font-medium text-muted-foreground",
      options.class,
    ),
  );

/** A key on a keyboard. */
export const Kbd = <Msg>(h: Html.H<Msg>, options: ClassOption = {}) =>
  h.kbd.class(
    cn(
      "rounded-xs border px-1 font-mono text-2xs text-muted-foreground",
      options.class,
    ),
  );
