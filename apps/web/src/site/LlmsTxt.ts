/**
 * The site's own `llms.txt` and `llms-full.txt`, at the root of its origin
 * (https://llmstxt.org): what a language model or an agent reads first to
 * learn what Durablehooks is and where to read more. `llms.txt` is the
 * site's name and line, its pages, then the docs' sections as the kit
 * writes them, each page's Markdown linked; `llms-full.txt` is every docs
 * page's Markdown in reading order, in one file.
 *
 * The docs keep their own `llms.txt` beside them (`Docs.ts`); the kit
 * writes that one and knows nothing of Durablehooks, so the words about
 * the product are here.
 */
import type { Manifest } from "@durablehooks/docs-kit/Manifest";
import { llmsTxtSections } from "@durablehooks/docs-kit/LlmsTxt";
import { llmsFullTxt as kitFullTxt } from "@durablehooks/docs-kit/MarkdownPages";
import { defaults } from "./Links.ts";
import { toolNames, toolPages, hero, pricingHead, tagline } from "./Content.ts";

/** Where the site's `llms.txt` is. */
export const llmsTxtPath = "/llms.txt";

/** Where every docs page's Markdown is, in one file. */
export const llmsFullTxtPath = "/llms-full.txt";

/** The headline, as one line of text. */
const headline = `${hero.headline}${hero.accent}`;

/** The site's `llms.txt`, its links whole on `origin` when it is known. */
export const llmsTxt = (manifest: Manifest, origin = ""): string =>
  [
    "# Durablehooks",
    "",
    `> ${tagline}`,
    "",
    "## Site",
    "",
    `- [Home](${origin}/): ${headline}`,
    ...toolNames.map(
      (name) =>
        `- [${toolPages[name].heading}](${origin}${defaults[name]}): ${toolPages[name].description}`,
    ),
    `- [Pricing](${origin}/pricing): ${pricingHead.description}`,
    `- [Every docs page in one file](${origin}${llmsFullTxtPath}): ${manifest.title}, as Markdown.`,
    "",
    llmsTxtSections(manifest, { origin }),
  ].join("\n");

/** Every docs page's Markdown, in reading order. */
export const llmsFullTxt = (manifest: Manifest, origin = ""): string =>
  kitFullTxt(manifest, { origin });
