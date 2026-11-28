/**
 * Reads a request body for showing: as text when it is text, and laid out
 * and coloured when it is JSON.
 *
 * A body is bytes a stranger sent, so nothing here trusts it. What is not
 * valid UTF-8 is not shown as text, and what is too long to draw is cut.
 */

/** The most characters of a body the dashboard draws. */
export const maxShown = 200_000;

/** One piece of laid-out JSON, and what kind of thing it is. */
export interface Token {
  readonly kind: "key" | "string" | "number" | "punctuation" | "space";
  readonly text: string;
}

export type Shown =
  | { readonly _tag: "Empty" }
  | { readonly _tag: "Binary"; readonly size: number }
  | {
      readonly _tag: "Json";
      readonly tokens: ReadonlyArray<Token>;
      readonly cut: boolean;
    }
  | { readonly _tag: "Text"; readonly text: string; readonly cut: boolean };

const decoder = new TextDecoder("utf-8", { fatal: true });

const indent = (depth: number): Token => ({
  kind: "space",
  text: `\n${"  ".repeat(depth)}`,
});
const punctuation = (text: string): Token => ({ kind: "punctuation", text });

const layOut = (value: unknown, depth: number, out: Array<Token>): void => {
  if (Array.isArray(value)) {
    if (value.length === 0) {
      out.push(punctuation("[]"));
      return;
    }
    out.push(punctuation("["));
    value.forEach((item, index) => {
      out.push(indent(depth + 1));
      layOut(item, depth + 1, out);
      if (index < value.length - 1) out.push(punctuation(","));
    });
    out.push(indent(depth), punctuation("]"));
    return;
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value);
    if (entries.length === 0) {
      out.push(punctuation("{}"));
      return;
    }
    out.push(punctuation("{"));
    entries.forEach(([key, item], index) => {
      out.push(
        indent(depth + 1),
        { kind: "key", text: JSON.stringify(key) },
        punctuation(":"),
        { kind: "space", text: " " },
      );
      layOut(item, depth + 1, out);
      if (index < entries.length - 1) out.push(punctuation(","));
    });
    out.push(indent(depth), punctuation("}"));
    return;
  }
  out.push({
    kind: typeof value === "string" ? "string" : "number",
    text: JSON.stringify(value) ?? "null",
  });
};

/** The tokens of a value laid out with two spaces of indentation. */
export const tokens = (value: unknown): ReadonlyArray<Token> => {
  const out: Array<Token> = [];
  layOut(value, 0, out);
  return out;
};

/** A body as the dashboard shows it. */
export const show = (body: Uint8Array): Shown => {
  if (body.byteLength === 0) {
    return { _tag: "Empty" };
  }
  let text: string;
  try {
    text = decoder.decode(body);
  } catch {
    return { _tag: "Binary", size: body.byteLength };
  }
  if (text.length <= maxShown) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === "object" && parsed !== null) {
        return { _tag: "Json", tokens: tokens(parsed), cut: false };
      }
    } catch {
      // Not JSON: shown as the text it is.
    }
  }
  return {
    _tag: "Text",
    text: text.slice(0, maxShown),
    cut: text.length > maxShown,
  };
};

/** A body as text, when it is text. */
export const text = (body: Uint8Array): string | null => {
  try {
    return decoder.decode(body);
  } catch {
    return null;
  }
};
