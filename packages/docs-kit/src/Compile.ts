/**
 * Markdown sources and a site definition in, a manifest out: the whole of
 * the build, as a pure function of strings. Reading a directory is
 * `Directory.ts`'s; this module touches no file system, so it is tested
 * with sources written in the test.
 *
 * It refuses a site it would have to guess about, with the file and the
 * line: a page the navigation names that does not exist, a file the
 * navigation leaves out, a page without a title, two files at one address,
 * a heading of the first level in a page's body (the title is the page's
 * one), a code block in a language it does not know, Markdown outside the
 * vocabulary, and a link to a docs page or heading that is not there.
 * Links outside the base path are the host's, and not checked here.
 *
 * It runs at build time only: it loads the Markdown parser and the
 * highlighter, which a server rendering the pages never needs.
 */
import { type Markdown, MarkdownParser } from "@effect/ui/html";
import { Effect, Option, Schema } from "effect";
import { type HighlightedCode, titleOf } from "./Code.ts";
import * as Highlight from "./Highlight.ts";
import { islands } from "./Islands.ts";
import {
  type Manifest,
  type OutlineEntry,
  type Page,
  type PageLink,
  reservedIds,
  type Section,
} from "./Manifest.ts";
import { address, Frontmatter, SiteDefinition, SourceName } from "./Site.ts";
import { slugger } from "./Slug.ts";
import * as Walk from "./Walk.ts";

/** Why a site did not compile. */
export const Reason = Schema.Literals([
  "InvalidSite",
  "InvalidFileName",
  "DuplicateNavigation",
  "UnknownPage",
  "UnlistedPage",
  "DuplicateAddress",
  "InvalidMarkdown",
  "MissingTitle",
  "PageHeading",
  "UnknownLanguage",
  "BrokenLink",
]);
export type Reason = typeof Reason.Type;

export class CompileError extends Schema.TaggedError<CompileError>()(
  "CompileError",
  {
    reason: Reason,
    /** The file at fault, relative to the content directory. */
    file: Schema.String,
    /** Its 1-based line, when the fault is on one. */
    line: Schema.NullOr(Schema.Number),
    /** What is wrong, with the file and line in front. */
    message: Schema.String,
  },
) {}

const fail = (
  reason: Reason,
  file: string,
  line: number | null,
  detail: string,
) =>
  new CompileError({
    reason,
    file,
    line,
    message: `${file}${line === null ? "" : `:${line}`}: ${detail}`,
  });

/** One Markdown file: its path under the content directory, and its text. */
export interface Source {
  readonly file: string;
  readonly text: string;
}

/** The first line of a text that passes a test, 1-based; else `fallback`. */
const lineWhere = (
  text: string,
  test: (line: string) => boolean,
  fallback: number | null = null,
): number | null => {
  const index = text.split(/\r\n|\n|\r/).findIndex(test);
  return index === -1 ? fallback : index + 1;
};

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const fenceOf = (language: string) =>
  new RegExp(`^\\s*(\`{3,}|~{3,})\\s*${escape(language)}(\\s|$)`);

/**
 * A source's text after its frontmatter: the `---` fences at its top and
 * what is between them, and the blank lines that follow.
 */
const withoutFrontmatter = (text: string): string =>
  text
    .replace(/^---\r?\n[\s\S]*?\r?\n---[^\S\r\n]*(?:\r?\n|$)/, "")
    .replace(/^(?:[^\S\r\n]*\r?\n)+/, "");

/** A source after parsing, before its links are checked. */
interface Parsed {
  readonly source: string;
  readonly file: string;
  readonly text: string;
  readonly path: string;
  readonly group: string;
  readonly title: string;
  readonly description: string | null;
  readonly markdown: string;
  readonly document: Markdown.Document;
  readonly headingIds: ReadonlyArray<string>;
  readonly code: ReadonlyArray<HighlightedCode>;
  readonly outline: ReadonlyArray<OutlineEntry>;
  readonly sections: ReadonlyArray<Section>;
}

const decodeSite = Schema.decodeUnknownEffect(SiteDefinition);
const isSourceName = Schema.is(SourceName);

/**
 * A page's text, cut at its second- and third-level headings. Code is kept
 * with the prose around it: a search for a command should find the page
 * that runs it.
 */
const sectionsOf = (
  title: string,
  document: Markdown.Document,
  ids: ReadonlyMap<Markdown.Heading, string>,
): Array<Section> => {
  const sections: Array<Section> = [];
  let current = {
    id: null as string | null,
    title,
    parts: [] as Array<string>,
  };
  const close = () => {
    const text = current.parts.join(" ").replace(/\s+/g, " ").trim();
    if (current.id !== null || text !== "") {
      sections.push({ id: current.id, title: current.title, text });
    }
  };
  for (const node of Walk.blocks(document.blocks)) {
    if (node._tag === "Heading" && (node.level === 2 || node.level === 3)) {
      close();
      current = {
        id: ids.get(node) ?? null,
        title: Walk.plainText(node.content),
        parts: [],
      };
    } else if (node._tag === "CodeBlock") {
      current.parts.push(node.value);
    } else {
      current.parts.push(...Walk.inlinesOf(node).map(Walk.plainText));
    }
  }
  close();
  return sections;
};

/** One source, parsed and highlighted. */
const parse = Effect.fnUntraced(function* (
  source: Source & { readonly name: string; readonly path: string },
  group: string,
) {
  const parsed = yield* Effect.try({
    try: () =>
      MarkdownParser.parseMarkdownWithFrontmatter(source.text, {
        islands,
        frontmatter: Frontmatter,
      }),
    catch: (error) =>
      error instanceof MarkdownParser.ParseError
        ? fail("InvalidMarkdown", source.file, error.line, error.message)
        : fail("InvalidMarkdown", source.file, null, String(error)),
  });
  const fields = Option.getOrElse(parsed.frontmatter, () => ({}));
  const frontmatter = Schema.decodeUnknownSync(Frontmatter)(fields);
  const title = frontmatter.title?.trim() ?? "";
  if (title === "") {
    return yield* fail(
      "MissingTitle",
      source.file,
      1,
      'A page needs a title: start it with "---", "title: ...", "---".',
    );
  }
  const { document } = parsed;

  const headings = Walk.headings(document);
  const top = headings.find((heading) => heading.level === 1);
  if (top !== undefined) {
    return yield* fail(
      "PageHeading",
      source.file,
      lineWhere(source.text, (line) => /^\s{0,3}#\s/.test(line), 1),
      `"${Walk.plainText(top.content)}" is a first-level heading. The title is the page's one: start its sections at "##".`,
    );
  }
  const unique = slugger(reservedIds);
  const ids = new Map(
    headings.map((heading) => [
      heading,
      unique(Walk.plainText(heading.content)),
    ]),
  );

  const code: Array<HighlightedCode> = [];
  for (const block of Walk.codeBlocks(document)) {
    const language = Option.getOrNull(block.language);
    if (language !== null && !Highlight.isKnown(language)) {
      return yield* fail(
        "UnknownLanguage",
        source.file,
        lineWhere(source.text, (line) => fenceOf(language).test(line)),
        `No highlighting for "${language}". A fence may name: ${Highlight.languages.join(", ")}.`,
      );
    }
    code.push({
      language:
        language === null || !Highlight.isKnown(language) ? null : language,
      title: titleOf(Option.getOrUndefined(block.meta)),
      tokens: Highlight.highlight(block.value, language),
    });
  }

  const outline = headings.flatMap((heading): Array<OutlineEntry> =>
    heading.level === 2 || heading.level === 3
      ? [
          {
            level: heading.level,
            id: ids.get(heading) ?? "",
            text: Walk.plainText(heading.content),
          },
        ]
      : [],
  );

  return {
    source: source.name,
    file: source.file,
    text: source.text,
    path: source.path,
    group,
    title,
    description: frontmatter.description?.trim() || null,
    markdown: withoutFrontmatter(source.text),
    document,
    headingIds: headings.map((heading) => ids.get(heading) ?? ""),
    code,
    outline,
    sections: sectionsOf(title, document, ids),
  } satisfies Parsed;
});

/** Whether a URL points into the docs, and so must lead somewhere. */
const isInternal = (basePath: string, url: string): boolean =>
  basePath === ""
    ? url.startsWith("/")
    : url === basePath ||
      url.startsWith(`${basePath}/`) ||
      url.startsWith(`${basePath}#`) ||
      url.startsWith(`${basePath}?`);

/** Every link of every page leads to a page, and a heading, that exist. */
const checkLinks = Effect.fnUntraced(function* (
  basePath: string,
  pages: ReadonlyArray<Parsed>,
) {
  const byPath = new Map(pages.map((page) => [page.path, page]));
  for (const page of pages) {
    for (const block of Walk.blocks(page.document.blocks)) {
      for (const content of Walk.inlinesOf(block)) {
        for (const link of Walk.links(content)) {
          const { url } = link;
          const at = () =>
            lineWhere(
              page.text,
              (line) => line.includes(`](${url}`) || line.includes(`<${url}>`),
            );
          let target: Parsed | undefined = page;
          let fragment: string | undefined;
          if (url.startsWith("#")) {
            fragment = url.slice(1);
          } else if (isInternal(basePath, url)) {
            const [beforeHash = "", hash] = url.split("#", 2);
            const path = beforeHash.split("?", 1)[0] ?? "";
            target = byPath.get(path);
            fragment = hash;
            if (target === undefined) {
              return yield* fail(
                "BrokenLink",
                page.file,
                at(),
                `The link to ${url} leads to no page. Pages are at: ${[...byPath.keys()].join(", ")}.`,
              );
            }
          } else {
            continue;
          }
          if (
            fragment !== undefined &&
            fragment !== "" &&
            !target.headingIds.includes(fragment)
          ) {
            return yield* fail(
              "BrokenLink",
              page.file,
              at(),
              `The link to ${url} names a heading ${target.path} does not have. Its headings are: ${target.headingIds.map((id) => `#${id}`).join(", ") || "none"}.`,
            );
          }
        }
      }
    }
  }
});

/** The site these sources make, or the first thing wrong with them. */
export const compile = Effect.fn("DocsKit.compile")(function* (
  definition: typeof SiteDefinition.Encoded,
  sources: ReadonlyArray<Source>,
) {
  const site = yield* decodeSite(definition).pipe(
    Effect.mapError((error) =>
      fail("InvalidSite", "the site definition", null, error.message),
    ),
  );

  const byName = new Map<string, Source>();
  for (const source of sources) {
    const name = source.file.replace(/\.md$/, "");
    if (!source.file.endsWith(".md") || !isSourceName(name)) {
      return yield* fail(
        "InvalidFileName",
        source.file,
        null,
        "A page is a .md file named in lower-case words separated by -, in folders named the same way.",
      );
    }
    byName.set(name, source);
  }

  const listed: Array<{ readonly name: string; readonly group: string }> = [];
  const seen = new Set<string>();
  for (const group of site.navigation) {
    for (const name of group.pages) {
      if (seen.has(name)) {
        return yield* fail(
          "DuplicateNavigation",
          `${name}.md`,
          null,
          `The navigation lists ${name} twice. A page is in it once.`,
        );
      }
      seen.add(name);
      if (!byName.has(name)) {
        return yield* fail(
          "UnknownPage",
          `${name}.md`,
          null,
          `The navigation lists ${name} under "${group.title}", and there is no ${name}.md.`,
        );
      }
      listed.push({ name, group: group.title });
    }
  }
  for (const [name, source] of byName) {
    if (!seen.has(name)) {
      return yield* fail(
        "UnlistedPage",
        source.file,
        1,
        `${source.file} is in no navigation group. Add "${name}" to one, or remove the file.`,
      );
    }
  }

  const addresses = new Map<string, string>();
  const parsed: Array<Parsed> = [];
  for (const { name, group } of listed) {
    const source = byName.get(name);
    if (source === undefined) {
      continue;
    }
    const path = address(site.basePath, name);
    const other = addresses.get(path);
    if (other !== undefined) {
      return yield* fail(
        "DuplicateAddress",
        source.file,
        null,
        `${source.file} and ${other} are both served at ${path}.`,
      );
    }
    addresses.set(path, source.file);
    parsed.push(yield* parse({ ...source, name, path }, group));
  }

  yield* checkLinks(site.basePath, parsed);

  const linkTo = (page: Parsed | undefined): PageLink | null =>
    page === undefined ? null : { path: page.path, title: page.title };
  const pages = parsed.map((page, index): Page => ({
    source: page.source,
    file: page.file,
    path: page.path,
    title: page.title,
    description: page.description,
    group: page.group,
    markdown: page.markdown,
    document: page.document,
    headingIds: page.headingIds,
    code: page.code,
    outline: page.outline,
    previous: linkTo(parsed[index - 1]),
    next: linkTo(parsed[index + 1]),
    sections: page.sections,
  }));
  const bySource = new Map(pages.map((page) => [page.source, page]));
  const linkOf = (name: string): Array<PageLink> => {
    const page = bySource.get(name);
    return page === undefined ? [] : [{ path: page.path, title: page.title }];
  };

  return {
    title: site.title,
    description: site.description ?? null,
    basePath: site.basePath,
    navigation: site.navigation.map((group) => ({
      title: group.title,
      pages: group.pages.flatMap(linkOf),
    })),
    pages,
  } satisfies Manifest;
});
