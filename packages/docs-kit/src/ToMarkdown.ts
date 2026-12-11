/**
 * A parsed page written out again as plain Markdown, for a reader that
 * wants text rather than a page (`MarkdownPages.ts`).
 *
 * It is written from the document the compiler parsed, never from the
 * source text: the frontmatter is not in the document, so none of it can
 * leak, and the kit's directives are nodes there, so each is turned into
 * plain Markdown however deeply it is nested. A callout becomes a
 * blockquote that starts with its tone (and its title) in bold; steps and
 * code groups, and any other directive, become their contents.
 *
 * Every link goes through `link`, so a caller can make a path whole, or
 * point it somewhere else, without reading Markdown with a pattern.
 */
import type { Markdown } from "@effect/ui/html";
import { Option } from "effect";

export interface Options {
  /** What a link's or an image's address becomes. */
  readonly link?: ((url: string) => string) | undefined;
}

const tones: Readonly<Record<string, string>> = {
  note: "Note",
  tip: "Tip",
  warning: "Warning",
  danger: "Danger",
};

/**
 * Text, with what Markdown would read as syntax escaped. A tilde is
 * escaped wherever it is, since one or two of them strike text through.
 */
const escapeText = (value: string): string =>
  value
    .replace(/[\\`*[\]<~]/g, (character) => `\\${character}`)
    .replace(/&(?=[A-Za-z#])/g, "\\&")
    // An underscore inside a word is text; only at a word's edge can it
    // start or end emphasis.
    .replace(/_/g, (character, offset: number, whole: string) =>
      /\w/.test(whole[offset - 1] ?? "") && /\w/.test(whole[offset + 1] ?? "")
        ? character
        : `\\${character}`,
    );

/** A line of a paragraph that would otherwise start another kind of block. */
const escapeLineStart = (line: string): string => {
  if (/^(?:=+|-+)\s*$/.test(line)) {
    return `\\${line}`;
  }
  if (/^(?:#{1,6}(?:\s|$)|[>]|[-+](?:\s|$))/.test(line)) {
    return `\\${line}`;
  }
  const ordered = /^(\d{1,9})([.)])(\s|$)/.exec(line);
  if (ordered !== null) {
    return `${ordered[1]}\\${line.slice(ordered[1]?.length ?? 0)}`;
  }
  return line;
};

/**
 * A heading's text with a `#` at its end escaped: unescaped, it would be
 * read as the heading's optional closing sequence and dropped.
 */
const escapeHeadingEnd = (text: string): string =>
  text.endsWith("#") ? `${text.slice(0, -1)}\\#` : text;

/** Text for a heading of its own, every character of it read as text. */
export const headingText = (value: string): string =>
  escapeHeadingEnd(escapeText(value));

/** Text for a line of its own, every character of it read as text. */
export const lineText = (value: string): string =>
  escapeLineStart(escapeText(value));

/** The longest run of a character in a text. */
const longestRun = (value: string, character: string): number =>
  Math.max(
    0,
    ...Array.from(
      value.matchAll(new RegExp(`${character === "`" ? "`" : "~"}+`, "g")),
      (match) => match[0].length,
    ),
  );

/**
 * An address as a link's destination: in angle brackets only where it
 * must be. A backslash, and an ampersand that could start an entity, are
 * escaped, since a destination reads both.
 */
const destination = (address: string): string => {
  const url = address
    .replaceAll("\\", "\\\\")
    .replace(/&(?=[A-Za-z#])/g, "\\&");
  return /[\s()<>]/.test(url) ? `<${url.replaceAll(">", "%3E")}>` : url;
};

/** A title in quotes: its backslashes escaped first, then its quotes. */
const titlePart = (title: Option.Option<string>): string =>
  Option.match(title, {
    onNone: () => "",
    onSome: (text) =>
      ` "${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`,
  });

/**
 * A code span's padding. Markdown takes one space off each end of a span
 * that has a space at both and is not all spaces, so such a value is
 * padded to keep them, as one that starts or ends with a backtick is.
 */
const codePad = (value: string): string =>
  value.startsWith("`") ||
  value.endsWith("`") ||
  (value.startsWith(" ") && value.endsWith(" ") && value.trim() !== "")
    ? " "
    : "";

/**
 * Emphasis and strong text are written with `*`, or with `_` straight
 * after a `*`: two runs of stars that touch are read as one.
 */
const delimiter = (before: string): string =>
  before.endsWith("*") ? "_" : "*";

const inline = (
  node: Markdown.Inline,
  next: Markdown.Inline | undefined,
  before: string,
  link: (url: string) => string,
): string => {
  switch (node._tag) {
    case "Text": {
      const text = escapeText(node.value);
      // A `!` just before a link would make the link an image.
      return next?._tag === "Link" && text.endsWith("!")
        ? `${text.slice(0, -1)}\\!`
        : text;
    }
    case "InlineCode": {
      const fence = "`".repeat(longestRun(node.value, "`") + 1);
      const pad = codePad(node.value);
      return `${fence}${pad}${node.value}${pad}${fence}`;
    }
    case "HardBreak":
      return "\\\n";
    case "Emphasis": {
      const mark = delimiter(before);
      return `${mark}${inlines(node.content, link)}${mark}`;
    }
    case "Strong": {
      const mark = delimiter(before).repeat(2);
      return `${mark}${inlines(node.content, link)}${mark}`;
    }
    case "Strikethrough":
      return `~~${inlines(node.content, link)}~~`;
    case "Link":
      return `[${inlines(node.content, link)}](${destination(link(node.url))}${titlePart(node.title)})`;
    case "Image":
      return `![${escapeText(node.alt)}](${destination(link(node.url))}${titlePart(node.title)})`;
  }
};

const inlines = (
  nodes: ReadonlyArray<Markdown.Inline>,
  link: (url: string) => string,
): string =>
  nodes.reduce(
    (written, node, index) =>
      written + inline(node, nodes[index + 1], written, link),
    "",
  );

/** Each line of `text` after `first` on the first line and `rest` on the others. */
const prefixed = (text: string, first: string, rest: string): string =>
  text
    .split("\n")
    .map((line, index) =>
      line === "" ? rest.trimEnd() : `${index === 0 ? first : rest}${line}`,
    )
    .join("\n");

const cell = (
  content: ReadonlyArray<Markdown.Inline>,
  link: (url: string) => string,
): string =>
  inlines(content, link).replaceAll("|", "\\|").replaceAll("\\\n", " ");

const rule: Readonly<Record<Markdown.Alignment, string>> = {
  None: "---",
  Left: ":--",
  Center: ":-:",
  Right: "--:",
};

/**
 * A block as Markdown. `other` writes a list with its other marker (`)`
 * or `*`), for a list straight after one of its kind, which with the same
 * marker would be read as its continuation.
 */
const block = (
  node: Markdown.Block,
  link: (url: string) => string,
  other = false,
): string => {
  switch (node._tag) {
    case "Heading":
      return `${"#".repeat(node.level)} ${escapeHeadingEnd(inlines(node.content, link).replaceAll("\\\n", " "))}`;
    case "Paragraph":
      return inlines(node.content, link)
        .split("\n")
        .map(escapeLineStart)
        .join("\n");
    case "CodeBlock": {
      const info = [
        ...Option.toArray(node.language),
        ...Option.toArray(node.meta),
      ].join(" ");
      // A backtick fence's info string may hold no backtick.
      const character = info.includes("`") ? "~" : "`";
      const fence = character.repeat(
        Math.max(3, longestRun(node.value, character) + 1),
      );
      return `${fence}${info}\n${node.value}\n${fence}`;
    }
    case "List": {
      const start = Option.getOrElse(node.startNumber, () => 1);
      // Items of one paragraph each are a tight list; any longer one makes
      // the list loose, as its blank lines did.
      const tight = node.items.every(
        (item) =>
          item.blocks.length <= 1 &&
          item.blocks.every((each) => each._tag === "Paragraph"),
      );
      return node.items
        .map((item, index) => {
          const marker = node.isOrdered
            ? `${start + index}${other ? ")" : "."} `
            : other
              ? "* "
              : "- ";
          const text = blocks(item.blocks, link);
          return prefixed(text, marker, " ".repeat(marker.length));
        })
        .join(tight ? "\n" : "\n\n");
    }
    case "Blockquote":
      return prefixed(blocks(node.blocks, link), "> ", "> ");
    case "ThematicBreak":
      return "---";
    case "Table": {
      const row = (each: Markdown.TableRow) =>
        `| ${each.cells.map((one) => cell(one.content, link)).join(" | ")} |`;
      return [
        row(node.headerRow),
        `| ${node.alignments.map((alignment) => rule[alignment]).join(" | ")} |`,
        ...node.bodyRows.map(row),
      ].join("\n");
    }
    case "Island": {
      const contents = blocks(node.blocks, link);
      if (node.name !== "Callout") {
        return contents;
      }
      const tone = tones[node.attributes.tone ?? ""] ?? "Note";
      const title = node.attributes.title?.trim();
      const lead =
        title === undefined || title === ""
          ? `**${tone}**`
          : `**${tone}: ${escapeText(title)}**`;
      return prefixed(
        contents === "" ? lead : `${lead}\n\n${contents}`,
        "> ",
        "> ",
      );
    }
  }
};

/** Blocks, with directives that are only their contents opened up. */
const opened = (
  nodes: ReadonlyArray<Markdown.Block>,
): ReadonlyArray<Markdown.Block> =>
  nodes.flatMap((node) =>
    node._tag === "Island" && node.name !== "Callout"
      ? opened(node.blocks)
      : [node],
  );

const blocks = (
  nodes: ReadonlyArray<Markdown.Block>,
  link: (url: string) => string,
): string => {
  const written: Array<string> = [];
  // Whether each list was written with its other marker, so the next list
  // of its kind, straight after it, takes the one it did not.
  let previous: { readonly ordered: boolean; readonly other: boolean } | null =
    null;
  for (const node of opened(nodes)) {
    const other: boolean =
      node._tag === "List" &&
      previous !== null &&
      previous.ordered === node.isOrdered &&
      !previous.other;
    const text = block(node, link, other);
    if (text === "") {
      continue;
    }
    written.push(text);
    previous = node._tag === "List" ? { ordered: node.isOrdered, other } : null;
  }
  return written.join("\n\n");
};

/** A document as plain Markdown, with no directive in it. */
export const toMarkdown = (
  document: Markdown.Document,
  options: Options = {},
): string => blocks(document.blocks, options.link ?? ((url) => url));
