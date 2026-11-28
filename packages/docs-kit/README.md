# docs-kit

A documentation site from Markdown, on [Effect UI](https://github.com/Effect-TS/ui).
Pages are compiled at build time into a manifest of plain JSON, and rendered
on a server with view functions a host can replace. A page needs no script:
navigation, outline, steps, callouts and highlighted code are markup and CSS.

It depends on `effect`, `@effect/ui` and `prismjs`, and on nothing of the
repository it lives in.

## What a host provides

1. **A site definition** (`Site.ts`): a title, an optional description, the
   base path (`/docs`, or `` for an origin's root) and the navigation, as
   groups of page sources in reading order.

   ```ts
   const site = {
     title: "Acme docs",
     basePath: "/docs",
     navigation: [
       { title: "Get started", pages: ["index", "install"] },
       { title: "Reference", pages: ["reference/cli"] },
     ],
   } satisfies typeof SiteDefinition.Encoded;
   ```

2. **Markdown files**, one per page, under one directory. `index.md` is
   served at the base path, `install.md` at `<base>/install`,
   `reference/cli.md` at `<base>/reference/cli`. Each starts with
   frontmatter: `title` (required) and `description`. The page's title is
   its one first-level heading, so a body starts at `##`.

   The vocabulary is Effect UI's (CommonMark without raw HTML, GFM tables
   and strikethrough) plus three directives (`Islands.ts`):

   ````md
   :::Callout{tone="warning" title="Optional title"}
   note, tip, warning or danger
   :::

   :::Steps

   ### First

   ...

   ### Second

   ...
   :::

   :::CodeGroup

   ```bash [npm]
   npm install
   ```

   ```bash [bun]
   bun install
   ```

   :::
   ````

   A fence may name `bash` (`sh`, `shell`, `zsh`), `ts` (`typescript`),
   `js`, `json` or `text`, and a title in square brackets. A container
   inside another needs a longer fence on the outer one (`::::Steps`).

3. **A build step** that compiles the directory and writes the manifest
   somewhere its server can import it:

   ```ts
   import {
     compileDirectory,
     writeManifest,
   } from "@durablehooks/docs-kit/Directory";

   const manifest = yield * compileDirectory(site, "content/docs");
   yield * writeManifest(manifest, "generated/docs-manifest.json");
   ```

   The build fails with a `CompileError` naming the file and line for: a
   page the navigation names that does not exist, a file it leaves out, a
   page listed twice, a missing title, two files at one address, a
   first-level heading in a body, a fence in a language the kit cannot
   highlight, Markdown outside the vocabulary, and a link to a docs page or
   heading that does not exist. Links outside the base path are the host's
   to check.

4. **A Tailwind v4 stylesheet** that imports the kit's after its own theme
   (a reset of the colour namespace before it would otherwise remove the
   kit's colours):

   ```css
   @import "tailwindcss";
   /* the host's @theme */
   @import "@durablehooks/docs-kit/styles.css";
   ```

   The theme must define these colours, shadcn's standard names:
   `background`, `foreground`, `card`, `muted`, `muted-foreground`,
   `accent`, `border`, `primary`, `ring`, `destructive`; and the
   breakpoints `sm`, `md` and `lg`. `host-tokens.css` is that contract as a
   stylesheet, and `host.css` is what the linter checks the kit's classes
   against.

   And it sets these variables, for light and dark:

   | Variable                                                                                                                                                                                                                                                                              | What it colours or sizes                                        |
   | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
   | `--docs-syntax-keyword`, `--docs-syntax-string`, `--docs-syntax-comment`, `--docs-syntax-number`, `--docs-syntax-constant`, `--docs-syntax-function`, `--docs-syntax-type`, `--docs-syntax-property`, `--docs-syntax-variable`, `--docs-syntax-operator`, `--docs-syntax-punctuation` | Each kind of token in code. Unset, the text's own colour.       |
   | `--docs-callout-note`, `--docs-callout-tip`, `--docs-callout-warning`, `--docs-callout-danger`                                                                                                                                                                                        | A callout's edge and, faintly, its ground.                      |
   | `--docs-header-height`                                                                                                                                                                                                                                                                | The host's sticky header, so anchors and side columns clear it. |

5. **A page component** that renders `DocsLayout` for a page of the
   manifest, inside its own document and head:

   ```ts
   view: (h) =>
     DocsLayout(h, {
       manifest,
       page: Manifest.pageAt(manifest, h.props.path)!,
       header: SiteHeader(h),
       footer: SiteFooter(h),
       views, // optional replacements
     });
   ```

   `Manifest.documentTitle(manifest, page)` is the tab's title, and
   `page.description` the page's description.

6. **The docs script and the search index**, served as static files:

   ```ts
   // At build time, beside the manifest:
   await Bun.write(
     "dist/assets/docs-search.json",
     JSON.stringify(buildIndex(manifest)),
   );
   // And the browser entry, bundled like any other script:
   await Bun.build({
     entrypoints: [
       new URL(import.meta.resolve("@durablehooks/docs-kit/client/docs"))
         .pathname,
     ],
     outdir: "dist/assets",
     target: "browser",
     minify: true,
   });
   ```

   Each docs page loads the script once, deferred (`<script defer
src="/assets/docs.js"></script>`), and gives the layout the index's
   address: `DocsLayout(h, { ..., search: { index: "/assets/docs-search.json" } })`.
   The script needs `script-src 'self'; connect-src 'self'` and nothing
   more: no inline script, no inline style, no `eval`.

## What a host gets

| Module             | For                                                                                                                                                                                                                          |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Site.ts`          | The site definition and frontmatter Schemas, and `address`, a page's address from its source.                                                                                                                                |
| `Islands.ts`       | The directives and their attributes.                                                                                                                                                                                         |
| `Compile.ts`       | `compile(site, sources)`: strings in, manifest out, or a `CompileError`. Build time only.                                                                                                                                    |
| `Directory.ts`     | `readSources`, `compileDirectory` and `writeManifest`, with `node:fs`. Build time only.                                                                                                                                      |
| `Highlight.ts`     | Prism, mapped onto the kit's token kinds. Build time only.                                                                                                                                                                   |
| `Manifest.ts`      | The manifest's Schemas, `decode`, `encode`, `pageAt`, `documentTitle`.                                                                                                                                                       |
| `Code.ts`          | A highlighted block's Schema: its language, title and tokens.                                                                                                                                                                |
| `Slug.ts`          | Heading ids, GitHub-style and unique per page.                                                                                                                                                                               |
| `Walk.ts`          | The order the compiler and the renderer both visit a document in.                                                                                                                                                            |
| `Search.ts`        | `buildIndex(manifest)`, and the matching: `tokenize`, `search`, `excerpt`. Runs in the browser too.                                                                                                                          |
| `client/docs.ts`   | The browser entry: search, copy buttons, the current outline entry.                                                                                                                                                          |
| `LlmsTxt.ts`       | `llmsTxt(manifest, { origin })`: the site's contents as [llms.txt](https://llmstxt.org).                                                                                                                                     |
| `views/DocsLayout` | The page: header slot, navigation, article, outline, previous and next, footer slot. On a narrow screen the navigation is a `details`.                                                                                       |
| `views/Article`    | A page's body, with the views below.                                                                                                                                                                                         |
| `views/*`          | `Sidebar`, `Outline`, `Pager`, `Heading`, `Code` (with `Tokens` and `CodeTitle`), `Callout`, `Steps`, `CodeGroup`, `SearchButton` (and `searchOpenAttributes`), `SearchDialog`, `CopyButton`, `Announcer`, and `proseViews`. |

Each manifest page carries its frontmatter, its encoded document, the id of
every heading, every code block highlighted, its outline (second- and
third-level headings), the pages before and after it, and its text cut into
sections at its headings, for a search index.

Every view takes a `class`, which is added to its own classes. It does not
replace them: to change what a view sets, replace the view through
`DocsLayout`'s `views` (any of the `DocsViews`, or any prose node under
`views.prose`).

Modules a server or browser loads (`Manifest`, `Code`, `Walk`, `Slug`,
`LlmsTxt`, `views/*`) import neither the parser, the highlighter, nor Node.

## The docs script

`src/client/docs.ts` is plain DOM TypeScript, about 2.5 KB gzipped. It
imports nothing but `Search.ts`, which imports nothing at run time. It does
three things:

- **Search.** It shows the search buttons, and opens the dialog on a press,
  `Ctrl+K` or `Cmd+K`, or `/` when the reader is not typing in a field. It
  fetches the index the first time the dialog opens, matches as the reader
  types (every word must begin a word of an entry; a page's title ranks
  above a heading above the text), and lists results as links to a page
  and heading. The arrows choose, Enter follows, Escape or a press outside
  closes and gives the focus back. The input is a combobox over a listbox,
  with `aria-expanded`, `aria-activedescendant` and `aria-selected` kept
  true; how many results, or none, is said in a status line.
- **Copy.** It shows each code block's copy button, copies the block's
  text with `navigator.clipboard`, shows "Copied" on the button for a
  moment, and says so through the announcer.
- **The section being read.** It marks the entry of "On this page" whose
  section is at the top of the window with `aria-current="location"`, as
  the reader scrolls (`IntersectionObserver`).

Without the script a page reads the same, and none of these controls
shows. Code groups show every block, stacked under its title.

### The markup contract

The script finds what it works on by these attributes, and changes only
attributes and text. A host that replaces one of these views keeps them.

| Attribute                                       | On                                                | Rendered by    |
| ----------------------------------------------- | ------------------------------------------------- | -------------- |
| `data-docs-search-open`, `hidden`               | a button that opens search                        | `SearchButton` |
| `data-docs-search`, `data-index`                | the `dialog`; `data-index` is the index's address | `SearchDialog` |
| `data-docs-search-input`                        | the input, `role="combobox"`                      | `SearchDialog` |
| `data-docs-search-results`                      | the list, `role="listbox"`                        | `SearchDialog` |
| `data-docs-search-status`                       | the line that says how many                       | `SearchDialog` |
| `data-docs-search-result`                       | the `a` each result is copied from                | `SearchDialog` |
| `data-docs-result-page`, `-heading`, `-excerpt` | the parts of a result the script fills            | `SearchDialog` |
| `data-docs-code`                                | a code block's frame                              | `Code`         |
| `data-docs-copy`, `hidden`                      | its copy button                                   | `CopyButton`   |
| `data-docs-live`                                | the polite announcer                              | `Announcer`    |
| `data-docs-outline`                             | the outline's `nav`                               | `Outline`      |

What the script changes is drawn from attributes in `styles.css`
(`docs-result` for the chosen result, `docs-outline-link` for the current
entry, `docs-copy`, `docs-dialog`), so it never writes a class or a style.
Its motion stops under `prefers-reduced-motion`.

## Publishing it on its own

- Rename the package, and take it out of the workspace's catalog: pin
  `effect` and `@effect/ui` (a pkg.pr.new snapshot today) as peer
  dependencies.
- Its tests run on `bun:test` and need nothing else; `bun lint` in this
  repository checks its classes against `host.css`, which would need a lint
  configuration of its own.
- Its modules are published as TypeScript (`exports` point at `src/*.ts`):
  a standalone package would build them, or say that it needs a bundler.
- `Directory.ts` uses `node:fs`, and types it with `@types/bun`; under Node
  it needs `@types/node` instead.
