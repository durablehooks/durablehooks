/**
 * A page's body: its Markdown document, rendered with the prose views, the
 * heading and code views, and a view for each directive. What the compiler
 * worked out for a node (a heading's id, a block's tokens) is found by the
 * node itself: the renderer visits the document in the compiler's order
 * (`Walk.ts`) and pairs each heading and code block with its entry.
 */
import type { View } from "@effect/ui";
import { type Html, Markdown } from "@effect/ui/html";
import type { HighlightedCode } from "../Code.ts";
import { islands, type Tone } from "../Islands.ts";
import type { Page } from "../Manifest.ts";
import * as Walk from "../Walk.ts";
import { Callout } from "./Callout.ts";
import { Code } from "./Code.ts";
import { CodeGroup } from "./CodeGroup.ts";
import { Heading } from "./Heading.ts";
import { type ProseViews, proseViews } from "./Prose.ts";
import { Steps } from "./Steps.ts";

type Blocks<Msg> = ReadonlyArray<View.Content<Msg>>;

/** The views a page's body is drawn with. Each can be replaced. */
export interface ArticleViews<Msg> {
  /** Any prose node but a heading and a code block. */
  readonly prose: Partial<ProseViews<Msg>>;
  readonly Heading: (
    h: Html.H<Msg>,
    options: {
      readonly level: 2 | 3 | 4 | 5 | 6;
      readonly id: string;
      readonly children: Markdown.InlineContent<Msg>;
    },
  ) => View.Content<Msg>;
  readonly Code: (
    h: Html.H<Msg>,
    options: { readonly code: HighlightedCode },
  ) => View.Content<Msg>;
  readonly Callout: (
    h: Html.H<Msg>,
    options: {
      readonly tone: Tone;
      readonly title?: string | undefined;
      readonly children: Blocks<Msg>;
    },
  ) => View.Content<Msg>;
  readonly Steps: (
    h: Html.H<Msg>,
    options: { readonly children: Blocks<Msg> },
  ) => View.Content<Msg>;
  readonly CodeGroup: (
    h: Html.H<Msg>,
    options: { readonly children: Blocks<Msg> },
  ) => View.Content<Msg>;
}

export const articleViews = <Msg>(): ArticleViews<Msg> => ({
  prose: {},
  Heading,
  Code,
  Callout,
  Steps,
  CodeGroup,
});

interface Index {
  readonly ids: ReadonlyMap<Markdown.Heading, string>;
  readonly code: ReadonlyMap<Markdown.CodeBlock, HighlightedCode>;
}

const indexes = new WeakMap<Page, Index>();

/** Each heading's id and each code block's tokens, by the node. */
const indexOf = (page: Page): Index => {
  const known = indexes.get(page);
  if (known !== undefined) {
    return known;
  }
  const headings = Walk.headings(page.document);
  const blocks = Walk.codeBlocks(page.document);
  const index: Index = {
    ids: new Map(
      headings.map((heading, at) => [heading, page.headingIds[at] ?? ""]),
    ),
    code: new Map(
      blocks.flatMap((block, at) => {
        const code = page.code[at];
        return code === undefined ? [] : [[block, code] as const];
      }),
    ),
  };
  indexes.set(page, index);
  return index;
};

/** The blocks of a page's body, to place in the article. */
export const Article = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly page: Page;
    readonly views?: Partial<ArticleViews<Msg>> | undefined;
  },
): Array<View.Content<Msg>> => {
  const index = indexOf(options.page);
  const views = { ...articleViews<Msg>(), ...options.views };
  return Markdown.viewBlocks(h, options.page.document, {
    views: {
      ...proseViews<Msg>(),
      ...views.prose,
      Heading: (h, node, content) =>
        views.Heading(h, {
          // The compiler refuses a first-level heading in a body.
          level: node.level === 1 ? 2 : node.level,
          id: index.ids.get(node) ?? "",
          children: content,
        }),
      CodeBlock: (h, node) =>
        views.Code(h, {
          code: index.code.get(node) ?? {
            language: null,
            title: null,
            tokens: [{ kind: null, text: node.value }],
          },
        }),
    },
    // The views need nothing, but `islandsFor` reads that from their return
    // type and finds a union it cannot see into.
    islands: Markdown.islandsFor(islands, {
      Callout: (h, { tone, title }, content) =>
        views.Callout(h, { tone, title, children: content }),
      Steps: (h, _attributes, content) => views.Steps(h, { children: content }),
      CodeGroup: (h, _attributes, content) =>
        views.CodeGroup(h, { children: content }),
    }) as Markdown.Islands<Msg>,
  });
};
