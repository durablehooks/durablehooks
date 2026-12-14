/**
 * The docs, joined to the site. The pages are Markdown in
 * `content/docs/`; the kit (`@durablehooks/docs-kit`) compiles them at
 * build time and lays them out. This module says the two things only this
 * site knows: which pages there are and in what order (`site`), and how
 * the kit's views are drawn with this site's components (`views`).
 *
 * It is read twice. `Build.ts` reads `site` to compile the manifest, so
 * this module must not import the manifest itself (`DocsManifest.ts`
 * does): a fresh checkout has none until the build has run.
 *
 * The colours the kit asks for (`--docs-*`) are set in `styles/tokens.css`.
 */
import type { SiteDefinition } from "@durablehooks/docs-kit/Site";
import { CodeTitle, Tokens } from "@durablehooks/docs-kit/views/Code";
import { CopyButton } from "@durablehooks/docs-kit/views/CopyButton";
import type { DocsViews } from "@durablehooks/docs-kit/views/DocsLayout";
import { Sidebar } from "@durablehooks/docs-kit/views/Sidebar";
import { searchOpenAttributes } from "@durablehooks/docs-kit/views/Search";
import { BrandMark } from "#ui/brand";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import { Code, CodeBlock, Kbd } from "#ui/code";
import * as Icons from "#ui/icons";
import { InputIcon } from "#ui/input";
import { Table, TableFrame, TableHead } from "#ui/table";

/** The navigation: every page, in reading order, under its group. */
export const site = {
  title: "Durablehooks docs",
  description:
    "Durablehooks receives webhooks from the services you use, stores each one, and delivers it to your apps.",
  basePath: "/docs",
  rootSections: ["blog", "compare"],
  navigation: [
    { title: "Get started", pages: ["index", "quickstart"] },
    {
      title: "Using Durablehooks",
      pages: [
        "receiving",
        "sending",
        "routing",
        "verifying-signatures",
        "deliveries",
        "issues",
        "signed-deliveries",
        "inspecting",
        "environments",
        "plans-and-usage",
        "local-development",
        "api-keys",
      ],
    },
    { title: "Reference", pages: ["cli", "config-file"] },
    {
      title: "CLI commands",
      pages: [
        "cli/init",
        "cli/login",
        "cli/dev",
        "cli/connect",
        "cli/views",
        "cli/targets",
        "cli/apply",
        "cli/providers",
        "cli/inbox",
        "cli/publish",
        "cli/send",
        "cli/requests",
        "cli/issues",
        "cli/alerts",
        "cli/listen",
        "cli/replay",
        "cli/trigger",
        "cli/secrets",
        "cli/workspaces",
        "cli/update",
      ],
    },
    // Last: a guide is for someone who does not use Durablehooks yet, and
    // is reached from a search, not read in order, so the path from the
    // Quickstart into the rest of the docs is not broken by one.
    {
      title: "Guides",
      pages: [
        "guides/index",
        "guides/stripe",
        "guides/stripe-subscriptions",
        "guides/github",
        "guides/shopify",
        "guides/shopify-replay",
        "guides/polar",
        "guides/clerk",
        "guides/resend",
        "guides/standard-webhooks",
        "guides/gitlab",
        "guides/localhost",
        "guides/cloudflare-workers",
        "guides/duplicates",
        "guides/ci",
        "guides/fan-out",
        "guides/agents",
      ],
    },
    {
      title: "Compare",
      pages: [
        "compare/index",
        "compare/hookdeck",
        "compare/svix",
        "compare/ngrok",
        "compare/stripe-cli",
        "compare/smee",
        "compare/webhook-site",
        "compare/convoy",
      ],
    },
    { title: "Blog", pages: ["blog/index", "blog/replay", "blog/signatures"] },
  ],
} as const satisfies typeof SiteDefinition.Encoded;

/** The address of `llms.txt`, beside the pages. */
export const llmsTxtPath = `${site.basePath}/llms.txt`;

const alignments = {
  None: undefined,
  Left: undefined,
  Center: "text-center",
  Right: "text-right",
} as const;

/**
 * The kit's views that this site draws with its own components: code as
 * the dashboard shows it, tables in the dashboard's frame, and the search
 * control as the dashboard's search field. The rest keep the kit's look,
 * which is drawn from the same tokens.
 */
export const views: Partial<DocsViews<never>> = {
  Sidebar: (h, { manifest, current }) =>
    Sidebar(h, {
      current,
      manifest: {
        ...manifest,
        navigation: manifest.navigation.filter(
          (group) =>
            group.pages[0]?.path.startsWith("/docs") &&
            (group.title !== "CLI commands" || current.startsWith("/docs/cli")),
        ),
      },
      icon: (path) =>
        path.startsWith("/docs/guides/")
          ? BrandMark(h, {
              name: path.slice("/docs/guides/".length),
              title: path.slice("/docs/guides/".length),
              size: "sm",
            })
          : path.startsWith("/docs/cli")
            ? Icons.Terminal(h, 14)
            : Icons.BookOpen(h, 14),
    }),
  prose: {
    InlineCode: (h, { value }) =>
      // Kept whole: a name like `x-durablehooks-delivery-id` broken at a
      // hyphen reads as two.
      Code(h, {
        class: cn("rounded-sm border bg-muted px-1 py-px whitespace-nowrap"),
      }).children(value),
    Table: (h, _table, headerRow, bodyRows) =>
      TableFrame(h, { class: cn("mt-5 overflow-x-auto first:mt-0") }).children(
        Table(h, { class: cn("text-sm") }).children(
          h.thead.children(headerRow),
          h.tbody.children(bodyRows),
        ),
      ),
    TableRow: (h, _row, cells) =>
      h.tr.class(cn("border-b last:border-b-0")).children(cells),
    TableCell: (h, _cell, content, alignment, isHeader) =>
      isHeader
        ? TableHead(h, { class: alignments[alignment] })
            .attr("scope", "col")
            .children(content)
        : // A docs table says something in each cell, so a cell wraps
          // where a list screen's would be cut.
          h.td
            .class(
              cn(
                // The first column names something (a flag, a status), and
                // is kept on one line; a narrow window scrolls the table.
                "px-3 py-2.5 align-top first:pl-4 first:whitespace-nowrap",
                alignments[alignment],
              ),
            )
            .children(content),
  },
  Code: (h, { code }) =>
    code.title === "Agent prompt"
      ? h.div
          .attr("data-docs-code", "")
          .class(cn("mt-4 rounded-lg border p-4"))
          .children(
            h.button
              .attrs({
                "data-docs-copy": "",
                "data-agent-prompt": "",
                type: "button",
                hidden: "",
              })
              .class(buttonVariants({ size: "sm" }))
              .children("Copy prompt for agent"),
            h.details.class(cn("mt-2 first:mt-0")).children(
              h.summary
                .class(cn("cursor-pointer text-sm font-medium"))
                .children("Read the prompt"),
              CodeBlock(h, {
                class: cn(
                  "mt-3 max-h-none whitespace-pre-wrap text-foreground",
                ),
              })
                .attr("tabindex", "0")
                .children(h.code.children(Tokens(h, code.tokens))),
            ),
          )
      : h.div
          .attrs({
            "data-language": code.language ?? "text",
            "data-docs-code": "",
          })
          .class(
            cn(
              "relative mt-5 overflow-hidden rounded-lg border bg-muted first:mt-0",
            ),
          )
          .children(
            CodeTitle(h, { class: cn("pr-20") }).children(
              code.title ??
                (code.language === "bash"
                  ? "Terminal"
                  : (code.language ?? "Example")),
            ),
            CopyButton(h),
            CodeBlock(h, { class: cn("max-h-none text-foreground") })
              .attr("tabindex", "0")
              .children(h.code.children(Tokens(h, code.tokens))),
          ),
  // Drawn as the dashboard's search field (`InputGroup`), as a button
  // that opens the search: no ring, a darker border under the pointer.
  SearchButton: (h, { class: className }) =>
    h.button
      .attrs(searchOpenAttributes)
      .class(
        cn(
          "flex h-8 w-full cursor-pointer items-center rounded-md border border-input bg-background pr-1.5 text-muted-foreground transition-colors duration-150 hover:border-ring hover:text-foreground",
          className,
        ),
      )
      .children(
        InputIcon(h).children(Icons.Search(h)),
        h.span.class(cn("flex-1 pl-2 text-left")).children("Search"),
        Kbd(h).attr("aria-hidden", "true").children("/"),
      ),
};
