/**
 * What a document is once the kit's directives are written as plain
 * Markdown, and adjacent text joined: the shape `ToMarkdown`'s output must
 * parse back to.
 */
import { Markdown } from "@effect/ui/html";

const tones: Record<string, string> = {
  note: "Note",
  tip: "Tip",
  warning: "Warning",
  danger: "Danger",
};

const joinText = (
  nodes: ReadonlyArray<Markdown.Inline>,
): Array<Markdown.InlineEncoded> => {
  const out: Array<Markdown.InlineEncoded> = [];
  for (const node of nodes) {
    const encoded: Markdown.InlineEncoded =
      node._tag === "Emphasis" ||
      node._tag === "Strong" ||
      node._tag === "Strikethrough"
        ? { _tag: node._tag, content: joinText(node.content) }
        : node._tag === "Link"
          ? {
              _tag: "Link",
              url: node.url,
              title: node.title._tag === "Some" ? node.title.value : null,
              content: joinText(node.content),
            }
          : node._tag === "Image"
            ? {
                _tag: "Image",
                url: node.url,
                alt: node.alt,
                title: node.title._tag === "Some" ? node.title.value : null,
              }
            : node;
    const last = out.at(-1);
    if (encoded._tag === "Text" && last?._tag === "Text") {
      out[out.length - 1] = { _tag: "Text", value: last.value + encoded.value };
    } else {
      out.push(encoded);
    }
  }
  return out;
};

const blocks = (nodes: ReadonlyArray<Markdown.Block>): Array<unknown> =>
  nodes.flatMap((node): Array<unknown> => {
    switch (node._tag) {
      case "Heading":
        return [
          {
            _tag: node._tag,
            level: node.level,
            content: joinText(node.content),
          },
        ];
      case "Paragraph":
        return [{ _tag: node._tag, content: joinText(node.content) }];
      case "CodeBlock":
        return [Markdown.encodeDocument({ blocks: [node] }).blocks[0]];
      case "List":
        return [
          {
            _tag: "List",
            isOrdered: node.isOrdered,
            startNumber: node.isOrdered
              ? node.startNumber._tag === "Some"
                ? node.startNumber.value
                : 1
              : null,
            items: node.items.map((item) => blocks(item.blocks)),
          },
        ];
      case "Blockquote":
        return [{ _tag: "Blockquote", blocks: blocks(node.blocks) }];
      case "ThematicBreak":
        return [{ _tag: "ThematicBreak" }];
      case "Table":
        return [
          {
            _tag: "Table",
            alignments: node.alignments,
            rows: [node.headerRow, ...node.bodyRows].map((row) =>
              row.cells.map((cell) => joinText(cell.content)),
            ),
          },
        ];
      case "Island": {
        if (node.name !== "Callout") {
          return blocks(node.blocks);
        }
        const tone = tones[node.attributes.tone ?? ""] ?? "Note";
        const title = node.attributes.title;
        return [
          {
            _tag: "Blockquote",
            blocks: [
              {
                _tag: "Paragraph",
                content: [
                  {
                    _tag: "Strong",
                    content: [
                      {
                        _tag: "Text",
                        value: title === undefined ? tone : `${tone}: ${title}`,
                      },
                    ],
                  },
                ],
              },
              ...blocks(node.blocks),
            ],
          },
        ];
      }
    }
  });

/** A document's shape, with directives as plain Markdown writes them. */
export const shape = (document: Markdown.Document): Array<unknown> =>
  blocks(document.blocks);
