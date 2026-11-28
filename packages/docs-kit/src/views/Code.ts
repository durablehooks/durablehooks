/**
 * A code block as the compiler highlighted it: a frame, its title when the
 * fence gave one, and the text as spans named by what each token is
 * (`text-docs-syntax-keyword` and the rest), coloured by the host through
 * the `--docs-syntax-*` variables. It needs no script and no `style`;
 * the docs script shows its copy button (`CopyButton.ts`).
 */
import type { Html } from "@effect/ui/html";
import type { HighlightedCode, Token, TokenKind } from "../Code.ts";
import { CopyButton } from "./CopyButton.ts";
import { cx } from "./cx.ts";

/** The class each kind of token is drawn with. */
export const tokenClasses: Readonly<Record<TokenKind, string>> = {
  keyword: cx("text-docs-syntax-keyword"),
  string: cx("text-docs-syntax-string"),
  comment: cx("text-docs-syntax-comment"),
  number: cx("text-docs-syntax-number"),
  constant: cx("text-docs-syntax-constant"),
  function: cx("text-docs-syntax-function"),
  type: cx("text-docs-syntax-type"),
  property: cx("text-docs-syntax-property"),
  variable: cx("text-docs-syntax-variable"),
  operator: cx("text-docs-syntax-operator"),
  punctuation: cx("text-docs-syntax-punctuation"),
};

/** The tokens of a block as text and spans, to go inside a `code`. */
export const Tokens = <Msg>(h: Html.H<Msg>, tokens: ReadonlyArray<Token>) =>
  tokens.map((token) =>
    token.kind === null
      ? token.text
      : h.span.class(tokenClasses[token.kind]).children(token.text),
  );

/** Where a block's title is shown, above its text. */
export const CodeTitle = <Msg>(
  h: Html.H<Msg>,
  options: { readonly class?: string | undefined } = {},
) =>
  h.div.class(
    cx(
      "border-b px-4 py-2 font-mono text-xs text-muted-foreground",
      options.class,
    ),
  );

export const Code = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly code: HighlightedCode;
    readonly class?: string | undefined;
  },
) => {
  const { code } = options;
  return h.div
    .attrs({ "data-language": code.language ?? "text", "data-docs-code": "" })
    .class(
      cx(
        "relative mt-5 overflow-hidden rounded-lg border bg-muted first:mt-0",
        options.class,
      ),
    )
    .children(
      code.title !== null && CodeTitle(h).children(code.title),
      CopyButton(h),
      h.pre
        // A block wider than the column scrolls, and a keyboard can reach
        // it to do so.
        .attr("tabindex", "0")
        .class(
          cx(
            "overflow-x-auto px-4 py-3 font-mono text-sm leading-relaxed text-foreground",
          ),
        )
        .children(h.code.children(Tokens(h, code.tokens))),
    );
};
