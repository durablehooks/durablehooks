/**
 * "Verify in your code", on Connections: how a destination checks that a
 * delivery came from Durablehooks, in the language its code is written in
 * (`domain/VerifySnippets.ts`). Each snippet reads the destination's
 * signing secret from a variable it names, and never holds the secret.
 *
 * Which language is shown is what the person chose, so it is the Model;
 * it is worth keeping on Back, and holds nothing secret.
 */
import { UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { cn } from "#lib/cn";
import { Card, CardContent, CardHeader, CardTitle } from "#ui/card";
import { Code, CodeBlock } from "#ui/code";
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

export const VerifyInCode = Html.component({
  name: "VerifyInCode",
  props: Schema.Struct({}),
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
    return Card(h, { class: cn("overflow-hidden") })
      .attr("data-slot", "verify-in-code")
      .children(
        CardHeader(h, { class: cn("flex-wrap") }).children(
          CardTitle(h).children("Verify in your code"),
          h.span.class(cn("flex-1")),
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
        ),
        CardContent(h).children(
          h.p
            .class(cn("max-w-2xl text-muted-foreground"))
            .children(
              "Every delivery carries a signature in the Standard Webhooks format (",
              Code(h).children("webhook-id"),
              ", ",
              Code(h).children("webhook-timestamp"),
              ", ",
              Code(h).children("webhook-signature"),
              "), made with its destination's own signing secret, unless its sender sent ",
              Code(h).children("webhook-*"),
              " headers of its own that are not a whole Standard Webhooks set: those go as sent, with none of ours. Reveal the secret above, keep it in ",
              Code(h).children(VerifySnippets.variable),
              ", and check each delivery before trusting it, refusing any that does not verify:",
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
          h.p
            .class(cn("mt-3 text-xs text-muted-foreground"))
            .children(
              "Check the raw body, exactly as it arrived. While a secret is rolled, a signed delivery carries a signature for each secret in force, and any one passes. A verified source's own signature (Stripe's, say) is made fresh too, so the provider's own check keeps working with the secret you already have.",
            ),
        ),
      );
  },
});
