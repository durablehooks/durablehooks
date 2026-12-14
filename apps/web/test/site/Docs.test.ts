/**
 * The docs as pages of the site: under the site's header with Docs marked,
 * drawn from the compiled manifest, and with every link on every page,
 * the site's and the docs', leading somewhere this origin serves.
 */
import { describe, expect, test } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { Effect, Option } from "effect";
import * as VerifySnippets from "../../src/app/domain/VerifySnippets.ts";
import { docsSearchIndex } from "../../src/Build.ts";
import { site } from "../../src/site/Docs.ts";
import * as DocsManifest from "../../src/site/DocsManifest.ts";
import * as Links from "../../src/site/Links.ts";
import { makeDocsPage } from "../../src/site/pages/DocsPage.ts";
import * as Render from "../../src/site/Render.ts";
import * as AppShell from "../../src/worker/AppShell.ts";
import * as Site from "../../src/worker/Site.ts";

const links = Links.defaults;
const manifest = await Effect.runPromise(DocsManifest.load);
const DocsPage = makeDocsPage(manifest);
const rendered = await Effect.runPromise(Render.render(links));
const served = Site.make(rendered);
const shell = AppShell.make();

describe("the docs", () => {
  test("are every page the navigation names, each at its address", () => {
    const named = site.navigation.flatMap((group) => group.pages);
    expect(manifest.pages.map((page) => page.source)).toEqual(named);
    for (const page of manifest.pages) {
      expect(rendered.pages.has(page.path)).toBe(true);
    }
    expect(rendered.pages.has("/docs")).toBe(true);
  });

  it.effect("are set in the site's header and footer, with Docs marked", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(DocsPage, { links, path: "/docs/cli" });

      s.expect(HtmlLocator.role("banner")).toHaveCount(1);
      s.expect(HtmlLocator.role("main")).toHaveCount(1);
      s.expect(HtmlLocator.role("contentinfo")).toHaveCount(1);
      s.expect(HtmlLocator.role("heading", { level: 1 })).toHaveText("CLI");
      s.expect(
        Locator.inside(
          HtmlLocator.role("navigation", { name: "Site" }),
          HtmlLocator.role("link", { name: "Docs" }),
        ),
      ).toHaveAttribute("aria-current", "page");
      s.expect(
        HtmlLocator.role("link", { name: "Skip to content" }),
      ).toHaveAttribute("href", "#main");
      s.expect(
        Locator.inside(
          Locator.attr("data-slot", "docs-sidebar"),
          HtmlLocator.role("link", { name: "CLI" }),
        ),
      ).toHaveAttribute("aria-current", "page");
    }),
  );

  test("each page has its own title and description", () => {
    const titles = new Set<string>();
    for (const page of manifest.pages) {
      const body = rendered.pages.get(page.path) ?? "";
      const title = /<title[^>]*>([^<]*)<\/title>/.exec(body)?.[1] ?? "";
      expect(title).toBe(`${page.title} · Durablehooks docs`);
      titles.add(title);
      expect(page.description).not.toBeNull();
      expect(body).toContain(
        `<meta name="description" content="${page.description ?? ""}"`,
      );
    }
    expect(titles.size).toBe(manifest.pages.length);
  });

  test("a page is its Markdown, code included, as text", () => {
    const body = rendered.pages.get("/docs/deliveries") ?? "";
    const text = body.replace(/<[^>]+>/g, "");

    expect(body).toContain("<pre");
    expect(text).toContain("x-durablehooks-delivery-id");
    expect(text).toContain("dh deliveries list");
  });

  test("show the dashboard's own code for checking a delivery's signature", async () => {
    // The docs and "Verify in your code" say the same code. The page is
    // formatted as Markdown is, so a long line may be broken differently:
    // compared without the layout.
    const page = await Bun.file(
      new URL("../../content/docs/signed-deliveries.md", import.meta.url),
    ).text();
    const bare = (code: string) =>
      code.replace(/\s+/g, "").replace(/,\)/g, ")");
    for (const snippet of VerifySnippets.snippets) {
      expect({
        snippet: snippet.id,
        shown: bare(page).includes(bare(snippet.code)),
      }).toEqual({
        snippet: snippet.id,
        shown: true,
      });
      if (snippet.install !== null) {
        expect(page).toContain(snippet.install);
      }
    }
    expect(page).toContain(VerifySnippets.variable);
  });

  test("llms.txt lists every page, by its Markdown", () => {
    const text = rendered.texts.get("/docs/llms.txt") ?? "";
    for (const page of manifest.pages) {
      expect(text).toContain(`[${page.title}](${page.path}.md)`);
    }
  });

  test("each page's Markdown is its title, its description, then plain Markdown", () => {
    for (const page of manifest.pages) {
      const markdown = rendered.markdown.get(`${page.path}.md`)?.body ?? "";
      expect(markdown.startsWith(`# ${page.title}\n\n`)).toBe(true);
      if (page.description !== null) {
        expect(markdown).toContain(`\n\n> ${page.description}\n\n`);
      }
      for (const entry of page.outline) {
        expect(markdown).toContain(
          `${"#".repeat(entry.level)} ${entry.text}\n`,
        );
      }
      // No directive of the kit's, and never the frontmatter.
      expect(markdown).not.toMatch(/^\s*:{3,}/m);
      expect(markdown).not.toMatch(/^title: /m);
    }
  });

  test("with the origin, a page's Markdown links whole, and to the docs' Markdown", async () => {
    const origin = "https://durablehooks.test";
    const hosted = await Effect.runPromise(
      Render.render(links, Option.some(origin)),
    );
    let docsLinks = 0;
    for (const [path, { body, canonical }] of hosted.markdown) {
      expect(canonical).toBe(`${origin}${path.slice(0, -".md".length)}`);
      for (const [, url = ""] of body.matchAll(/\]\(([^)\s]+)/g)) {
        expect({ path, url, relative: url.startsWith("/") }).toEqual({
          path,
          url,
          relative: false,
        });
        if (url.startsWith(`${origin}/docs`)) {
          docsLinks++;
          const [address = ""] = url.split("#");
          expect({
            url,
            markdown: hosted.markdown.has(address.slice(origin.length)),
          }).toEqual({
            url,
            markdown: true,
          });
        }
      }
    }
    expect(docsLinks).toBeGreaterThan(10);
    // Without it, each is as the page wrote it.
    expect(rendered.markdown.get("/docs/quickstart.md")?.body).toContain(
      "](/app)",
    );
    expect(rendered.markdown.get("/docs/quickstart.md")?.canonical).toBeNull();
  });

  test("each page names its Markdown in its head, and the Markdown exists", () => {
    for (const page of manifest.pages) {
      const body = rendered.pages.get(page.path) ?? "";
      const head = /<head>(.*?)<\/head>/s.exec(body)?.[1] ?? "";
      const alternate =
        /<link rel="alternate" type="text\/markdown" href="([^"]+)" \/>/.exec(
          head,
        )?.[1];
      expect(alternate).toBe(`${page.path}.md`);
      expect(rendered.markdown.has(alternate ?? "")).toBe(true);
    }
  });
});

describe("every link on every page", () => {
  const documents = [...rendered.pages, ["404", rendered.notFound] as const];
  const idsOf = (body: string) =>
    new Set(Array.from(body.matchAll(/\sid="([^"]+)"/g), (match) => match[1]));

  test("on this origin leads to an address it serves, and to a heading it has", () => {
    let checked = 0;
    for (const [from, body] of documents) {
      const page = body.slice(body.indexOf("<body"));
      for (const [, href = ""] of page.matchAll(/href="([^"]*)"/g)) {
        if (!href.startsWith("/") && !href.startsWith("#")) {
          continue;
        }
        const [path = "", fragment] = href.split("#", 2);
        if (path === "") {
          // A link within the page: the heading must be on it.
          expect({ from, href, found: idsOf(body).has(fragment) }).toEqual({
            from,
            href,
            found: true,
          });
          checked++;
          continue;
        }
        const target = path;
        const answered =
          shell.respond({ method: "GET", path: target }) ??
          served.respond({ method: "GET", path: target });
        expect({ from, href, status: answered.status }).toEqual({
          from,
          href,
          status: 200,
        });
        if (
          fragment !== undefined &&
          fragment !== "" &&
          !target.startsWith("/app")
        ) {
          const targetBody = rendered.pages.get(target) ?? "";
          expect({
            from,
            href,
            found: idsOf(targetBody).has(fragment),
          }).toEqual({
            from,
            href,
            found: true,
          });
        }
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(100);
  });
});

describe("the search index", () => {
  test("is built beside the script, and leads only to pages and headings the site has", async () => {
    const index = (await Bun.file(docsSearchIndex).json()) as {
      readonly version: number;
      readonly entries: ReadonlyArray<
        readonly [string, string, string, string]
      >;
    };

    expect(index.version).toBe(1);
    expect(index.entries.length).toBeGreaterThan(manifest.pages.length);
    for (const [, , url] of index.entries) {
      const [path = "", fragment] = url.split("#", 2);
      expect({
        url,
        status: served.respond({ method: "GET", path }).status,
      }).toEqual({
        url,
        status: 200,
      });
      if (fragment !== undefined) {
        expect({
          url,
          found: (rendered.pages.get(path) ?? "").includes(` id="${fragment}"`),
        }).toEqual({
          url,
          found: true,
        });
      }
    }
  });
});

test("a reader can discover the tutorials, buying guides, articles and tools from home", () => {
  for (const [hub, destination] of [
    ["/docs/guides", "/docs/guides/github"],
    ["/docs/guides", "/docs/guides/stripe-subscriptions"],
    ["/docs/guides", "/docs/guides/shopify-replay"],
    ["/docs/guides", "/docs/guides/cloudflare-workers"],
    ["/compare", "/compare/hookdeck"],
    ["/blog", "/blog/replay"],
    ["/tools", "/inbox"],
  ] as const) {
    expect(rendered.pages.get("/")).toContain(`href="${hub}"`);
    expect(rendered.pages.get(hub)).toContain(
      `${hub === "/tools" ? "action" : "href"}="${destination}"`,
    );
    expect(rendered.pages.has(hub)).toBe(true);
  }
});
