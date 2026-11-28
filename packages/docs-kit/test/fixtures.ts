/**
 * A small site the tests compile: two groups, three pages, every
 * directive, and links between the pages.
 */
import { Effect } from "effect";
import { compile, type Source } from "../src/Compile.ts";
import type { SiteDefinition } from "../src/Site.ts";

export const site = {
  title: "Kit",
  description: "A site for the tests.",
  basePath: "/docs",
  navigation: [
    { title: "Start", pages: ["index", "guides/setup"] },
    { title: "Reference", pages: ["reference"] },
  ],
} satisfies typeof SiteDefinition.Encoded;

export const page = (title: string, body: string, description?: string) =>
  `---\ntitle: ${title}\n${description === undefined ? "" : `description: ${description}\n`}---\n\n${body}`;

export const sources: ReadonlyArray<Source> = [
  {
    file: "index.md",
    text: page(
      "Welcome",
      [
        "Read the [setup](/docs/guides/setup#install), or [below](#usage).",
        "",
        "## Usage",
        "",
        ':::Callout{tone="warning" title="Careful"}',
        "Mind the `step`.",
        ":::",
        "",
        "## Usage",
        "",
        "| a | b |",
        "|:--|--:|",
        "| 1 | 2 |",
      ].join("\n"),
      "Where to begin.",
    ),
  },
  {
    file: "guides/setup.md",
    text: page(
      "Setup",
      [
        "::::Steps",
        "### Install",
        "",
        "```bash [Install it]",
        "bun install",
        "```",
        "",
        "### Configure",
        "",
        ":::CodeGroup",
        "```ts [a.ts]",
        "const a = 1",
        "```",
        "```json [b.json]",
        '{"a": true}',
        "```",
        ":::",
        "::::",
        "",
        "#### Deeper",
        "",
        "Text.",
      ].join("\n"),
    ),
  },
  {
    file: "reference.md",
    text: page("Reference", "## Main\n\nSee [home](/docs)."),
  },
];

export const manifest = await Effect.runPromise(compile(site, sources));
