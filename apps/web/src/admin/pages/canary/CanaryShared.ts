/**
 * What the Canary screen and an event's screen both draw and run: what a
 * deployment without a canary is told, and reading the canary again. Apart
 * from both, since the Canary screen draws an event's in its panel.
 */
import { Command } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { Effect } from "effect";
import { cn } from "#lib/cn";
import { Banner } from "#ui/banner";
import { Code } from "#ui/code";
import { CanaryTag } from "../../queries/tags.ts";

/** The settings that give a deployment a canary, on the admin Worker. */
export const canaryUrlSetting = "DURABLEHOOKS_CANARY_URL";
export const canaryTokenSetting = "DURABLEHOOKS_CANARY_TOKEN";

/** Reads the canary again, after it did not answer. */
export class ReadCanaryAgain extends Command.Service<ReadCanaryAgain>()(
  "canary/ReadCanaryAgain",
  { invalidates: () => [CanaryTag] },
) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.void));
}

/**
 * What a deployment without a canary is shown: what one is, and the two
 * settings that give it one. Shown on both screens.
 */
export const NoCanary = <M>(h: Html.H<M>) => {
  const named = (text: string) =>
    Code(h, { class: cn("font-medium text-foreground") }).children(text);
  return Banner(h, { class: cn("block") })
    .attr("data-slot", "no-canary")
    .children(
      h.strong
        .class(cn("block font-semibold text-foreground"))
        .children("This deployment has no canary."),
      h.p
        .class(cn("mt-1"))
        .children(
          "A canary is a customer of the service that knows what it sent. Run from here, it sends events in named scenarios, each with what must happen to it, and checks every one, so it can say whether the service did the right thing.",
        ),
      h.p
        .class(cn("mt-1"))
        .children(
          "To show one here, set ",
          named(canaryUrlSetting),
          " to the canary's address and ",
          named(canaryTokenSetting),
          " to the token it was deployed with, on the admin Worker, and deploy.",
        ),
    );
};
