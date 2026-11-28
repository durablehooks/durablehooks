/**
 * The one order in which a document's blocks are visited: each block, then
 * what it contains, top to bottom. The compiler numbers headings and code
 * blocks in this order, and the renderer finds each one's id and tokens by
 * visiting the same document the same way, so the two cannot disagree.
 */
import type { Markdown } from "@effect/ui/html";

/** Every block of a document, nested ones included, in reading order. */
export const blocks = function* (
  nodes: ReadonlyArray<Markdown.Block>,
): Generator<Markdown.Block> {
  for (const node of nodes) {
    yield node;
    switch (node._tag) {
      case "List":
        for (const item of node.items) {
          yield* blocks(item.blocks);
        }
        break;
      case "Blockquote":
      case "Island":
        yield* blocks(node.blocks);
        break;
      default:
        break;
    }
  }
};

/** Every heading, in reading order. */
export const headings = (
  document: Markdown.Document,
): ReadonlyArray<Markdown.Heading> =>
  Array.from(blocks(document.blocks)).filter(
    (node): node is Markdown.Heading => node._tag === "Heading",
  );

/** Every code block, in reading order. */
export const codeBlocks = (
  document: Markdown.Document,
): ReadonlyArray<Markdown.CodeBlock> =>
  Array.from(blocks(document.blocks)).filter(
    (node): node is Markdown.CodeBlock => node._tag === "CodeBlock",
  );

/** The words of inline content, as a reader would say them. */
export const plainText = (nodes: ReadonlyArray<Markdown.Inline>): string =>
  nodes
    .map((node) => {
      switch (node._tag) {
        case "Text":
        case "InlineCode":
          return node.value;
        case "HardBreak":
          return " ";
        case "Image":
          return node.alt;
        case "Emphasis":
        case "Strong":
        case "Strikethrough":
        case "Link":
          return plainText(node.content);
      }
    })
    .join("");

/** Every link in inline content, nested ones included. */
export const links = function* (
  nodes: ReadonlyArray<Markdown.Inline>,
): Generator<Markdown.Link> {
  for (const node of nodes) {
    if (node._tag === "Link") {
      yield node;
    }
    if (
      node._tag === "Emphasis" ||
      node._tag === "Strong" ||
      node._tag === "Strikethrough" ||
      node._tag === "Link"
    ) {
      yield* links(node.content);
    }
  }
};

/** The inline content a block holds directly: a paragraph's, a table's cells'. */
export const inlinesOf = (
  node: Markdown.Block,
): ReadonlyArray<ReadonlyArray<Markdown.Inline>> => {
  switch (node._tag) {
    case "Heading":
    case "Paragraph":
      return [node.content];
    case "Table":
      return [node.headerRow, ...node.bodyRows].flatMap((row) =>
        row.cells.map((cell) => cell.content),
      );
    default:
      return [];
  }
};
