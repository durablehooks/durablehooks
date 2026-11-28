/**
 * The default views, as a reader and a screen reader find them: the
 * layout's landmarks and navigation, a page's body with its directives,
 * and a host's replacements. Rendered as scenes, and once on the server,
 * to check the markup has nothing that runs and no `style`.
 */
import { describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { Effect, Schema } from "effect";
import * as Manifest from "../src/Manifest.ts";
import { type DocsViews, DocsLayout } from "../src/views/DocsLayout.ts";
import { manifest } from "./fixtures.ts";

const pageAt = (path: string) => {
  const found = Manifest.pageAt(manifest, path);
  if (found === undefined) throw new Error(path);
  return found;
};

const makePage = (views?: Partial<DocsViews<never>>) =>
  Html.component({
    name: "TestPage",
    props: Schema.Struct({ path: Schema.String }),
    model: Schema.Struct({}),
    message: Schema.Never,
  }).make({
    init: () => ({}),
    update: ($) => $.model,
    view: (h) =>
      DocsLayout(h, {
        manifest,
        page: pageAt(h.props.path),
        header: h.header.children("The host's header"),
        footer: h.footer.children("The host's footer"),
        views,
        search: { index: "/search.json" },
      }),
  });

const DocsPage = makePage();

const scene = (path: string, page = DocsPage) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        return yield* HtmlScene.make(page, { path });
      }),
    ),
  );

const html = async (path: string) =>
  (
    await Effect.runPromise(
      HtmlServer.renderToHtml(DocsPage, { path }, { budget: 0, static: true }),
    )
  ).html;

describe("the layout", () => {
  test("puts the page between the host's header and footer, with one main and one h1", async () => {
    const s = await scene("/docs");
    s.expect(HtmlLocator.role("banner")).toHaveText("The host's header");
    s.expect(HtmlLocator.role("contentinfo")).toHaveText("The host's footer");
    s.expect(HtmlLocator.role("main")).toHaveAttribute("id", "main");
    s.expect(HtmlLocator.role("heading", { level: 1 })).toHaveText("Welcome");
    s.expect(Locator.text("Where to begin.")).toExist();
  });

  test("marks the page being read in the navigation, and no other", async () => {
    const s = await scene("/docs/guides/setup");
    // Once beside the article, once folded above it for a narrow screen.
    const nav = HtmlLocator.role("navigation", { name: "Kit" });
    s.expect(nav).toHaveCount(2);
    s.expect(
      HtmlLocator.role("link", { name: "Setup", current: "page" } as never),
    ).toExist();
    s.expect(
      Locator.inside(
        Locator.attr("data-slot", "docs-sidebar"),
        HtmlLocator.role("link", { name: "Setup" }),
      ),
    ).toHaveAttribute("aria-current", "page");
    s.expect(
      Locator.inside(
        Locator.attr("data-slot", "docs-sidebar"),
        HtmlLocator.role("link", { name: "Welcome" }),
      ),
    ).toHaveAttribute("aria-current", false);
    s.expect(HtmlLocator.role("list", { name: "Reference" })).toHaveCount(2);
  });

  test("outlines the page, and leads on to the pages either side", async () => {
    const s = await scene("/docs/guides/setup");
    const outline = HtmlLocator.role("navigation", { name: "On this page" });
    s.expect(
      Locator.inside(outline, HtmlLocator.role("link", { name: "Install" })),
    ).toHaveAttribute("href", "#install");
    s.expect(
      Locator.inside(outline, HtmlLocator.role("link", { name: "Configure" })),
    ).toHaveAttribute("href", "#configure");
    const pager = HtmlLocator.role("navigation", {
      name: "Previous and next page",
    });
    s.expect(
      Locator.inside(
        pager,
        HtmlLocator.role("link", { name: /Previous\s*Welcome/ }),
      ),
    ).toHaveAttribute("href", "/docs");
    s.expect(
      Locator.inside(
        pager,
        HtmlLocator.role("link", { name: /Next\s*Reference/ }),
      ),
    ).toHaveAttribute("href", "/docs/reference");
  });

  test("leaves out an outline of fewer than two entries", async () => {
    const s = await scene("/docs/reference");
    s.expect(
      HtmlLocator.role("navigation", { name: "On this page" }),
    ).toHaveCount(0);
  });
});

describe("a page's body", () => {
  test("gives each heading its id, as a link to itself", async () => {
    const s = await scene("/docs");
    s.expect(
      HtmlLocator.role("heading", { level: 2, name: "Usage" }),
    ).toHaveCount(2);
    const body = await html("/docs");
    expect(body).toContain('<h2 id="usage"');
    expect(body).toContain('<h2 id="usage-1"');
    expect(body).toContain('<a href="#usage-1"');
  });

  test("draws a callout as a note, with its title", async () => {
    const s = await scene("/docs");
    s.expect(HtmlLocator.role("note")).toHaveCount(1);
    s.expect(
      Locator.inside(HtmlLocator.role("note"), Locator.text("Careful")),
    ).toExist();
    s.expect(HtmlLocator.role("note")).toHaveAttribute("data-tone", "warning");
  });

  test("draws steps around their headings, and a group of code blocks with their titles", async () => {
    const s = await scene("/docs/guides/setup");
    s.expect(
      Locator.inside(
        Locator.attr("data-slot", "steps"),
        HtmlLocator.role("heading", { level: 3 }),
      ),
    ).toHaveCount(2);
    const group = Locator.attr("data-slot", "code-group");
    s.expect(Locator.inside(group, Locator.text("a.ts"))).toExist();
    s.expect(Locator.inside(group, Locator.text("b.json"))).toExist();
    s.expect(Locator.text("Install it")).toExist();
  });

  test("colours code by the kind of each token, with classes", async () => {
    const body = await html("/docs/guides/setup");
    expect(body).toContain(
      '<span class="text-docs-syntax-keyword">const</span>',
    );
    expect(body).toContain(
      '<span class="text-docs-syntax-function">bun</span>',
    );
    expect(body).toContain(
      '<span class="text-docs-syntax-property">"a"</span>',
    );
  });

  test("aligns a table's columns with classes, and heads its columns", async () => {
    const s = await scene("/docs");
    s.expect(HtmlLocator.role("columnheader", { name: "a" })).toHaveAttribute(
      "scope",
      "col",
    );
    const body = await html("/docs");
    expect(body).toMatch(/<td class="[^"]*text-right[^"]*">2<\/td>/);
  });

  test("runs nothing and sets no style", async () => {
    for (const path of ["/docs", "/docs/guides/setup", "/docs/reference"]) {
      const body = await html(path);
      expect(body).not.toContain("style=");
      expect(body).not.toContain("<script");
      expect(body).not.toMatch(/\son[a-z]+=/);
    }
  });
});

describe("a host's views", () => {
  test("replace the kit's, one at a time", async () => {
    const page = makePage({
      Callout: (h, { tone, children }) =>
        h.aside.attr("data-host", tone).children(children),
      prose: { InlineCode: (h, { value }) => h.kbd.children(value) },
    });
    const s = await scene("/docs", page);
    s.expect(Locator.attr("data-host", "warning")).toExist();
    s.expect(HtmlLocator.role("note")).toHaveCount(0);
    s.expect(
      Locator.inside(
        Locator.attr("data-slot", "docs-body"),
        Locator.tag("kbd"),
      ),
    ).toHaveText("step");
    // The rest are the kit's.
    s.expect(
      HtmlLocator.role("heading", { level: 2, name: "Usage" }),
    ).toHaveCount(2);
  });
});

describe("the controls the docs script drives", () => {
  test("are hidden until it shows them", async () => {
    const body = await html("/docs/guides/setup");
    for (const button of body.match(/<button[^>]*>/g) ?? []) {
      expect(button).toMatch(/\shidden[\s=>]/);
    }
    // Two ways to open search (beside the article, and beside "Menu"), and
    // a copy button per code block.
    expect(body.match(/data-docs-search-open/g)).toHaveLength(2);
    expect(body.match(/<button[^>]*data-docs-copy/g)).toHaveLength(3);
    expect(body.match(/data-docs-code/g)).toHaveLength(3);
  });

  test("search is a dialog with a labelled combobox over a list of results", async () => {
    const s = await scene("/docs");
    // The dialog is closed, so a reader finds none of this until it opens:
    // its parts are found by their attributes.
    const input = Locator.attr("data-docs-search-input", "");
    s.expect(input).toHaveAttribute("role", "combobox");
    s.expect(input).toHaveAttribute("id", "docs-search-input");
    s.expect(input).toHaveAttribute("aria-controls", "docs-search-results");
    s.expect(input).toHaveAttribute("aria-expanded", "false");
    s.expect(input).toHaveAttribute("aria-autocomplete", "list");
    s.expect(Locator.tag("label")).toHaveAttribute("for", "docs-search-input");
    s.expect(Locator.attr("data-docs-search-results", "")).toHaveAttribute(
      "id",
      "docs-search-results",
    );
    s.expect(Locator.attr("data-docs-search", "")).toHaveAttribute(
      "data-index",
      "/search.json",
    );
    s.expect(Locator.attr("data-docs-search-results", "")).toHaveAttribute(
      "role",
      "listbox",
    );
    s.expect(Locator.attr("data-docs-search-status", "")).toHaveAttribute(
      "role",
      "status",
    );
    s.expect(Locator.attr("data-docs-search-result", "")).toExist();
    const body = await html("/docs");
    expect(body).not.toMatch(/<dialog[^>]*\sopen/);
  });

  test("the page has a polite announcer, and the outline is marked for the script", async () => {
    const s = await scene("/docs/guides/setup");
    s.expect(Locator.attr("data-docs-live", "")).toHaveAttribute(
      "aria-live",
      "polite",
    );
    s.expect(Locator.attr("data-docs-outline", "")).toExist();
  });

  test("without a search index, there is no search", async () => {
    const plain = Html.component({
      name: "Plain",
      props: Schema.Struct({}),
      model: Schema.Struct({}),
      message: Schema.Never,
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) =>
        DocsLayout(h, { manifest, page: pageAt("/docs/guides/setup") }),
    });
    const body = (
      await Effect.runPromise(
        HtmlServer.renderToHtml(plain, {}, { budget: 0, static: true }),
      )
    ).html;
    expect(body).not.toContain("data-docs-search");
    expect(body).toContain("data-docs-copy");
  });
});
