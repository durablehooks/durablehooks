/**
 * The build: what a manifest holds, and every way a site fails to compile,
 * each naming its file and, where there is one, its line.
 */
import { describe, expect, test } from "bun:test";
import { Effect, Exit } from "effect";
import { compile, type CompileError, type Source } from "../src/Compile.ts";
import * as Manifest from "../src/Manifest.ts";
import { pageMarkdown } from "../src/MarkdownPages.ts";
import { manifest, page, site, sources } from "./fixtures.ts";

const failure = (
  definition: Parameters<typeof compile>[0],
  input: ReadonlyArray<Source>,
): CompileError => {
  const exit = Effect.runSyncExit(compile(definition, input));
  if (Exit.isSuccess(exit) || exit.cause.reasons[0]?._tag !== "Fail") {
    throw new Error("expected the compile to fail");
  }
  return exit.cause.reasons[0].error;
};

const replacing = (file: string, text: string) =>
  sources.map((source) => (source.file === file ? { file, text } : source));

describe("a page's frontmatter", () => {
  // The served Markdown is written from the parsed page, never cut from
  // the file: whatever the parser takes as frontmatter is not in it.
  for (const [name, text] of [
    [
      "after a byte order mark",
      `\uFEFF${page("Marked", "Body text.", "About it.")}`,
    ],
    [
      "with Windows line endings",
      page("Windows", "Body text.", "About it.").replaceAll("\n", "\r\n"),
    ],
  ] as const) {
    test(`${name} is not in the page's Markdown`, () => {
      const compiled = Effect.runSync(
        compile(site, replacing("reference.md", text)),
      );
      const reference = compiled.pages.find(
        (each) => each.path === "/docs/reference",
      );
      if (reference === undefined) throw new Error("no reference page");
      const markdown = pageMarkdown(compiled, reference);

      expect(markdown).toBe(
        `# ${reference.title}\n\n> About it.\n\nBody text.\n`,
      );
      expect(markdown).not.toMatch(/title:|description:|^---/m);
    });
  }
});

describe("a site that compiles", () => {
  test("has every page, in the navigation's order, at its address", () => {
    expect(manifest.pages.map((each) => [each.source, each.path])).toEqual([
      ["index", "/docs"],
      ["guides/setup", "/docs/guides/setup"],
      ["reference", "/docs/reference"],
    ]);
    expect(manifest.navigation).toEqual([
      {
        title: "Start",
        pages: [
          { path: "/docs", title: "Welcome" },
          { path: "/docs/guides/setup", title: "Setup" },
        ],
      },
      {
        title: "Reference",
        pages: [{ path: "/docs/reference", title: "Reference" }],
      },
    ]);
  });

  test("links each page to the one before and after it, across groups", () => {
    const [first, second, third] = manifest.pages;
    expect(first?.previous).toBeNull();
    expect(first?.next).toEqual({ path: "/docs/guides/setup", title: "Setup" });
    expect(second?.next).toEqual({
      path: "/docs/reference",
      title: "Reference",
    });
    expect(third?.previous).toEqual({
      path: "/docs/guides/setup",
      title: "Setup",
    });
    expect(third?.next).toBeNull();
  });

  test("keeps each page's frontmatter", () => {
    expect(manifest.pages[0]?.title).toBe("Welcome");
    expect(manifest.pages[0]?.description).toBe("Where to begin.");
    expect(manifest.pages[1]?.description).toBeNull();
    expect(manifest.pages[0]?.group).toBe("Start");
  });

  test("outlines the second- and third-level headings, inside directives too", () => {
    expect(manifest.pages[1]?.outline).toEqual([
      { level: 3, id: "install", text: "Install" },
      { level: 3, id: "configure", text: "Configure" },
    ]);
    expect(manifest.pages[1]?.headingIds).toEqual([
      "install",
      "configure",
      "deeper",
    ]);
  });

  test("gives a repeated heading a unique id, and never one the layout has", () => {
    expect(manifest.pages[0]?.headingIds).toEqual(["usage", "usage-1"]);
    expect(manifest.pages[2]?.headingIds).toEqual(["main-1"]);
  });

  test("highlights every code block, in order, with its title", () => {
    const code = manifest.pages[1]?.code ?? [];
    expect(code.map((each) => [each.language, each.title])).toEqual([
      ["bash", "Install it"],
      ["ts", "a.ts"],
      ["json", "b.json"],
    ]);
    expect(code[1]?.tokens).toContainEqual({ kind: "keyword", text: "const" });
  });

  test("cuts each page into sections of plain text, for search", () => {
    expect(manifest.pages[0]?.sections).toEqual([
      { id: null, title: "Welcome", text: "Read the setup, or below." },
      { id: "usage", title: "Usage", text: "Mind the step." },
      { id: "usage-1", title: "Usage", text: "a b 1 2" },
    ]);
    expect(manifest.pages[1]?.sections[0]).toEqual({
      id: "install",
      title: "Install",
      text: "bun install",
    });
  });

  test("is plain JSON, and decodes to what was encoded", () => {
    const json: unknown = JSON.parse(JSON.stringify(Manifest.encode(manifest)));
    expect(Manifest.decode(json)).toEqual(manifest);
    expect(Manifest.pageAt(manifest, "/docs/reference")?.title).toBe(
      "Reference",
    );
    expect(Manifest.documentTitle(manifest, manifest.pages[0]!)).toBe(
      "Welcome · Kit",
    );
  });

  test("serves a site at the root of an origin", () => {
    const root = Effect.runSync(
      compile(
        {
          ...site,
          basePath: "",
          navigation: [
            { title: "All", pages: ["index", "guides/setup", "reference"] },
          ],
        },
        [
          sources[0]!.file === "index.md"
            ? { file: "index.md", text: page("Home", "Hi.") }
            : sources[0]!,
          { file: "guides/setup.md", text: page("Setup", "## Install") },
          { file: "reference.md", text: page("Reference", "[Home](/)") },
        ],
      ),
    );
    expect(root.pages.map((each) => each.path)).toEqual([
      "/",
      "/guides/setup",
      "/reference",
    ]);
  });
});

describe("a site that does not compile", () => {
  test("a definition that is not one", () => {
    const error = failure({ ...site, basePath: "/docs/" }, sources);
    expect(error.reason).toBe("InvalidSite");
  });

  test("a file not named as a page is", () => {
    const error = failure(site, [
      ...sources,
      { file: "Notes.md", text: page("N", "") },
    ]);
    expect(error).toMatchObject({
      reason: "InvalidFileName",
      file: "Notes.md",
      line: null,
    });
  });

  test("a page the navigation lists twice", () => {
    const error = failure(
      {
        ...site,
        navigation: [
          ...site.navigation,
          { title: "Again", pages: ["reference"] },
        ],
      },
      sources,
    );
    expect(error).toMatchObject({
      reason: "DuplicateNavigation",
      file: "reference.md",
    });
  });

  test("a page the navigation lists that does not exist", () => {
    const error = failure(
      {
        ...site,
        navigation: [...site.navigation, { title: "More", pages: ["missing"] }],
      },
      sources,
    );
    expect(error).toMatchObject({
      reason: "UnknownPage",
      file: "missing.md",
      line: null,
    });
    expect(error.message).toContain('under "More"');
  });

  test("a file the navigation leaves out", () => {
    const error = failure(site, [
      ...sources,
      { file: "extra.md", text: page("Extra", "") },
    ]);
    expect(error).toMatchObject({
      reason: "UnlistedPage",
      file: "extra.md",
      line: 1,
    });
  });

  test("two files at one address", () => {
    const error = failure(
      {
        ...site,
        navigation: [
          {
            title: "All",
            pages: ["index", "guides/setup", "reference", "reference/index"],
          },
        ],
      },
      [...sources, { file: "reference/index.md", text: page("Again", "") }],
    );
    expect(error).toMatchObject({
      reason: "DuplicateAddress",
      file: "reference/index.md",
    });
    expect(error.message).toContain("/docs/reference");
  });

  test("Markdown outside the vocabulary, with its line", () => {
    const error = failure(
      site,
      replacing("reference.md", page("Reference", "Fine.\n\n<div>raw</div>")),
    );
    expect(error).toMatchObject({
      reason: "InvalidMarkdown",
      file: "reference.md",
      line: 7,
    });
  });

  test("a directive the kit does not have", () => {
    const error = failure(
      site,
      replacing("reference.md", page("Reference", '::Video{src="a"}')),
    );
    expect(error).toMatchObject({
      reason: "InvalidMarkdown",
      file: "reference.md",
    });
    expect(error.message).toContain("Video");
  });

  test("a callout of a tone the kit does not have", () => {
    const error = failure(
      site,
      replacing(
        "reference.md",
        page("Reference", ':::Callout{tone="loud"}\nHi\n:::'),
      ),
    );
    expect(error.reason).toBe("InvalidMarkdown");
  });

  test("a page with no title", () => {
    for (const text of [
      "## Only a body",
      "---\ndescription: No title\n---\n\nBody",
      "---\ntitle:  \n---\n",
    ]) {
      const error = failure(site, replacing("reference.md", text));
      expect(error).toMatchObject({
        reason: "MissingTitle",
        file: "reference.md",
        line: 1,
      });
    }
  });

  test("a first-level heading in a page's body, with its line", () => {
    const error = failure(
      site,
      replacing("reference.md", page("Reference", "Intro.\n\n# Again")),
    );
    expect(error).toMatchObject({
      reason: "PageHeading",
      file: "reference.md",
      line: 7,
    });
  });

  test("a code block in a language the kit cannot highlight", () => {
    const error = failure(
      site,
      replacing(
        "reference.md",
        page("Reference", "Text.\n\n```rust\nfn main() {}\n```"),
      ),
    );
    expect(error).toMatchObject({
      reason: "UnknownLanguage",
      file: "reference.md",
      line: 7,
    });
    expect(error.message).toContain("typescript");
  });

  test("a link to a page that does not exist, with its line", () => {
    const error = failure(
      site,
      replacing(
        "reference.md",
        page("Reference", "One.\n\nSee [nowhere](/docs/nowhere)."),
      ),
    );
    expect(error).toMatchObject({
      reason: "BrokenLink",
      file: "reference.md",
      line: 7,
    });
    expect(error.message).toContain("/docs/nowhere");
  });

  test("a link to a heading another page does not have", () => {
    const error = failure(
      site,
      replacing(
        "reference.md",
        page("Reference", "See [it](/docs/guides/setup#nope)."),
      ),
    );
    expect(error).toMatchObject({
      reason: "BrokenLink",
      file: "reference.md",
      line: 5,
    });
    expect(error.message).toContain("#install");
  });

  test("a link to a heading the same page does not have", () => {
    const error = failure(
      site,
      replacing("reference.md", page("Reference", "## Here\n\n[up](#there)")),
    );
    expect(error).toMatchObject({ reason: "BrokenLink", file: "reference.md" });
  });

  test("but not a link outside the docs, which is the host's", () => {
    const fine = Effect.runSyncExit(
      compile(
        site,
        replacing(
          "reference.md",
          page(
            "Reference",
            "[Pricing](/pricing) and [site](https://example.com/x#y)",
          ),
        ),
      ),
    );
    expect(Exit.isSuccess(fine)).toBe(true);
  });
});
