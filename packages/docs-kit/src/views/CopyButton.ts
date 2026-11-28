/**
 * A button that copies a code block's text, drawn in the block's corner.
 * It is rendered `hidden` with `data-docs-copy`, and the docs script shows
 * it, copies the text of the `code` in the same `[data-docs-code]` frame,
 * says so in the page's announcer (`Announcer.ts`), and shows "Copied" on
 * the button for a moment.
 */
import type { Html } from "@effect/ui/html";
import { cx } from "./cx.ts";

export const CopyButton = <Msg>(
  h: Html.H<Msg>,
  options: { readonly class?: string | undefined } = {},
) =>
  h.button
    .attrs({
      type: "button",
      hidden: "",
      "data-docs-copy": "",
      "aria-label": "Copy the code",
    })
    .class(
      cx(
        "docs-copy absolute top-1.5 right-1.5 rounded-md border bg-background px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground",
        options.class,
      ),
    )
    .children("Copy");
