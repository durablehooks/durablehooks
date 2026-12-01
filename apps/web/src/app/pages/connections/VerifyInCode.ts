/**
 * "Verify in your code", on Connections: how a destination checks that a
 * delivery came from Durablehooks, in the language its code is written in
 * (`domain/VerifySnippets.ts`). Each snippet reads the destination's
 * signing secret from a variable it names, and never holds the secret.
 *
 * Folded under the destinations until it is opened: it is the next step
 * after revealing a secret, and the code would otherwise be most of the
 * screen. The browser keeps whether it is open. Inside, beside the code,
 * what a delivery carries besides the request (the screen says it, from
 * which sources verify), and a link to the docs page that explains each
 * step, which shows the same snippets.
 *
 * Which language is shown is what the person chose, so it is the Model;
 * it is worth keeping on Back, and holds nothing secret.
 */
import { UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { cn } from "#lib/cn";
import { glyphSize, MarkTile } from "#ui/brand";
import { CodeBlock } from "#ui/code";
import { Disclosure, DisclosureSummary } from "#ui/disclosure";
import * as Icons from "#ui/icons";
import { TextLink } from "#ui/link";
import { Segmented, SegmentedButton } from "#ui/segmented";
import { Copyable } from "../../components/Copyable.ts";
import { CopyButton } from "../../components/CopyButton.ts";
import * as VerifySnippets from "../../domain/VerifySnippets.ts";

const Language = Schema.Literals(
  VerifySnippets.snippets.map((snippet) => snippet.id),
);

export const VerifyInCodeMessage = UiSchema.TaggedEnum({
  ClickedLanguage: { language: Language },
});

/** The docs page that explains a delivery's signature, with these snippets. */
export const docsPage = "/docs/signed-deliveries";

export const VerifyInCode = Html.component({
  name: "VerifyInCode",
  props: Schema.Struct({
    /** What a delivery carries besides the request, a line each. */
    carries: Schema.Array(Schema.String),
  }),
  model: Schema.Struct({ language: Language }),
  message: VerifyInCodeMessage,
}).make({
  init: () => ({ language: "node" as const }),
  update: {
    ClickedLanguage: ($, { language }) => $.evolve({ language }),
  },
  view: (h, model) => {
    const snippet =
      VerifySnippets.snippets.find((each) => each.id === model.language) ??
      VerifySnippets.snippets[0];
    return Disclosure(h, { variant: "card", class: cn("mt-4") })
      .attr("data-slot", "verify-in-code")
      .children(
        // Folded: it is the step after revealing a secret, not the screen.
        DisclosureSummary(h, { variant: "card" }).children(
          MarkTile(h, { class: cn("text-muted-foreground") }).children(
            Icons.Braces(h, glyphSize()),
          ),
          h.span
            .class(cn("min-w-0 flex-1"))
            .children(
              h.h3
                .class(cn("text-sm font-semibold"))
                .children("Verify in your code"),
            ),
          h.span
            .class(cn("text-xs text-muted-foreground max-sm:hidden"))
            .children(
              h.span.class(cn("group-open:hidden")).children("Show code"),
              h.span
                .class(cn("hidden group-open:inline"))
                .children("Hide code"),
            ),
        ),
        h.div.class(cn("p-4")).children(
          Segmented(h, { label: "Language" }).children(
            VerifySnippets.snippets.map((each) =>
              SegmentedButton(h, { current: each.id === model.language })
                .key(each.id)
                .on("click", () =>
                  VerifyInCodeMessage.ClickedLanguage({ language: each.id }),
                )
                .children(each.label),
            ),
          ),
          snippet !== undefined && [
            snippet.install !== null &&
              Copyable(h, {
                key: `install-${snippet.id}`,
                text: snippet.install,
                label: `Copy the command that installs the ${snippet.label} library`,
                class: cn("mt-3"),
              }),
            h.div
              .attr("data-slot", "snippet")
              .class(cn("relative mt-2 rounded-md border bg-muted"))
              .children(
                h.span.class(cn("absolute top-2 right-2")).children(
                  CopyButton(h, {
                    key: `code-${snippet.id}`,
                    props: {
                      text: snippet.code,
                      label: `Copy the ${snippet.label} code`,
                    },
                  }),
                ),
                CodeBlock(h, { class: cn("pr-10") }).children(snippet.code),
              ),
          ],
          // The one mistake everyone makes, said where the code is; the
          // rest (rolled secrets, a provider's signature made fresh, a
          // sender's own webhook-* headers) is the docs page's.
          h.p
            .class(cn("mt-3 text-xs text-muted-foreground"))
            .children("Check the raw body, exactly as it arrived."),
          h.h4
            .class(cn("mt-4 text-xs font-medium"))
            .children("What a delivery carries"),
          h.ul
            .attr("data-slot", "carries")
            .class(
              cn("mt-1 flex flex-col gap-1 pl-4 text-xs text-muted-foreground"),
            )
            .children(
              h.props.carries.map((line) =>
                h.li.key(line).class(cn("list-disc")).children(line),
              ),
            ),
          h.p
            .class(cn("mt-4 text-xs"))
            .children(TextLink(h, { href: docsPage }).children("Docs")),
        ),
      );
  },
});
