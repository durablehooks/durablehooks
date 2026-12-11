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

/** Text, with what Markdown would read as syntax escaped. */
const escapeText = (value: string): string =>
  value
    .replace(/[\\`*[\]<]/g, (character) => `\\${character}`)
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

/** The longest run of a character in a text. */
const longestRun = (value: string, character: string): number =>
  Math.max(
    0,
    ...Array.from(
      value.matchAll(new RegExp(`${character === "`" ? "`" : "~"}+`, "g")),
      (match) => match[0].length,
    ),
  );

/** An address as a link's destination: in angle brackets only where it must be. */
const destination = (url: string): string =>
  /[\s()<>]/.test(url) ? `<${url.replaceAll(">", "%3E")}>` : url;

const titlePart = (title: Option.Option<string>): string =>
  Option.match(title, {
    onNone: () => "",
    onSome: (text) => ` "${text.replaceAll('"', '\\"')}"`,
  });

const inlines = (
  nodes: ReadonlyArray<Markdown.Inline>,
  link: (url: string) => string,
): string =>
  nodes
    .map((node): string => {
      switch (node._tag) {
        case "Text":
          return escapeText(node.value);
        case "InlineCode": {
          const fence = "`".repeat(longestRun(node.value, "`") + 1);
          const pad =
            node.value.startsWith("`") || node.value.endsWith("`") ? " " : "";
          return `${fence}${pad}${node.value}${pad}${fence}`;
        }
        case "HardBreak":
          return "\\\n";
        case "Emphasis":
          return `*${inlines(node.content, link)}*`;
        case "Strong":
          return `**${inlines(node.content, link)}**`;
        case "Strikethrough":
          return `~~${inlines(node.content, link)}~~`;
        case "Link":
          return `[${inlines(node.content, link)}](${destination(link(node.url))}${titlePart(node.title)})`;
        case "Image":
          return `![${escapeText(node.alt)}](${destination(link(node.url))}${titlePart(node.title)})`;
      }
    })
    .join("");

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

const block = (node: Markdown.Block, link: (url: string) => string): string => {
  switch (node._tag) {
    case "Heading":
      return `${"#".repeat(node.level)} ${inlines(node.content, link).replaceAll("\\\n", " ")}`;
    case "Paragraph":
      return inlines(node.content, link)
        .split("\n")
        .map(escapeLineStart)
        .join("\n");
    case "CodeBlock": {
      const fence = "`".repeat(Math.max(3, longestRun(node.value, "`") + 1));
      const info = [
        ...Option.toArray(node.language),
        ...Option.toArray(node.meta),
      ].join(" ");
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
          const marker = node.isOrdered ? `${start + index}. ` : "- ";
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

const blocks = (
  nodes: ReadonlyArray<Markdown.Block>,
  link: (url: string) => string,
): string =>
  nodes
    .map((node) => block(node, link))
    .filter((text) => text !== "")
    .join("\n\n");

/** A document as plain Markdown, with no directive in it. */
export const toMarkdown = (
  document: Markdown.Document,
  options: Options = {},
): string => blocks(document.blocks, options.link ?? ((url) => url));
