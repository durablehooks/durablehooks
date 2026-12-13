/**
 * What each page says of itself to a search engine and a link preview: its
 * canonical address, and its Open Graph and Twitter card tags, each from
 * the page's own title and description. The canonical address and
 * `og:url` need the site's origin, so with none they are left out.
 */
import { describe, expect, test } from "bun:test";
import { Effect, Option } from "effect";
import * as Links from "../../src/site/Links.ts";
import * as Render from "../../src/site/Render.ts";

const origin = "https://durablehooks.test";
const hosted = await Effect.runPromise(
  Render.render(Links.defaults, Option.some(origin)),
);
const planned = await Effect.runPromise(Render.render(Links.defaults));

const headOf = (body: string) => /<head>(.*?)<\/head>/s.exec(body)?.[1] ?? "";

/** The decoded content of the meta tag with this `property` or `name`. */
const meta = (head: string, key: string): ReadonlyArray<string> =>
  Array.from(
    head.matchAll(
      new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)"`, "g"),
    ),
    (match) => decode(match[1] ?? ""),
  );

const decode = (value: string) =>
  value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

const titleOf = (head: string) =>
  decode(/<title[^>]*>([^<]*)<\/title>/.exec(head)?.[1] ?? "");

describe("with the site's origin", () => {
  for (const [path, body] of hosted.pages) {
    test(`${path} names its canonical address and its own card`, () => {
      const head = headOf(body);
      const description = meta(head, "description");

      expect(
        Array.from(
          head.matchAll(/<link rel="canonical" href="([^"]+)"/g),
          (match) => match[1],
        ),
      ).toEqual([`${origin}${path}`]);
      expect(meta(head, "og:url")).toEqual([`${origin}${path}`]);
      expect(meta(head, "og:title")).toEqual([titleOf(head)]);
      expect(description).toHaveLength(1);
      expect(meta(head, "og:description")).toEqual(description);
      expect(meta(head, "og:type")).toEqual([
        /^\/(docs|blog|compare)(?:\/|$)/.test(path) ? "article" : "website",
      ]);
      expect(meta(head, "og:site_name")).toEqual(["Durablehooks"]);
      expect(meta(head, "twitter:card")).toEqual(["summary_large_image"]);
      expect(meta(head, "og:image")).toEqual([`${origin}/assets/social.png`]);
      expect(meta(head, "twitter:image")).toEqual([
        `${origin}/assets/social.png`,
      ]);
    });
  }

  test("no two pages share a title or a description", () => {
    const heads = Array.from(hosted.pages.values(), headOf);
    const titles = heads.flatMap((head) => meta(head, "og:title"));
    const descriptions = heads.flatMap((head) => meta(head, "og:description"));

    expect(new Set(titles).size).toBe(hosted.pages.size);
    expect(new Set(descriptions).size).toBe(hosted.pages.size);
  });
});

describe("with no origin known", () => {
  for (const [path, body] of planned.pages) {
    test(`${path} names no canonical address, and keeps its card`, () => {
      const head = headOf(body);

      expect(head).not.toContain('rel="canonical"');
      expect(meta(head, "og:url")).toEqual([]);
      expect(meta(head, "og:image")).toEqual([]);
      expect(meta(head, "twitter:image")).toEqual([]);
      expect(meta(head, "twitter:card")).toEqual(["summary"]);
      expect(meta(head, "og:title")).toEqual([titleOf(head)]);
      expect(meta(head, "og:site_name")).toEqual(["Durablehooks"]);
    });
  }

  test("the 404 page names no address and no card", () => {
    const head = headOf(planned.notFound);
    expect(head).not.toContain('rel="canonical"');
    expect(head).not.toContain("og:");
  });
});
