/**
 * Start with the sender a developer already has in mind. A sample can
 * exercise delivery before a provider is configured, but cannot establish
 * that the provider's signature was checked.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import * as Icons from "#ui/icons";
import { TextLink } from "#ui/link";
import { ProviderMark } from "../../components/Provider.ts";
import * as Setup from "../../domain/Setup.ts";
import { AppRoute, href } from "../../routes.ts";

export const setupLink = (
  environmentId: EnvironmentId,
  way: Setup.Way,
  provider?: string,
) =>
  href(
    AppRoute.Setup({
      params: { environmentId },
      search: { way, ...(provider === undefined ? {} : { provider }) },
    }),
  );

// Keep the guided integrations beside Stripe, then show the remaining
// schemes in registry order.
const first = (provider: Setup.Provider) =>
  ["stripe", "github", "polar"].includes(provider.name);
const choices = [
  ...Setup.providers.filter(first),
  ...Setup.providers.filter((provider) => !first(provider)),
];

export const ProviderPicker = <M>(
  h: Html.H<M>,
  environmentId: EnvironmentId,
  routing: AppliedRouting | undefined,
) => {
  const senders = new Set(
    routing?.definition.connections.map((item) => item.source),
  );
  const option = cn(
    "flex min-h-14 items-center gap-2.5 rounded-lg border bg-background px-3 py-2 text-sm font-medium leading-snug text-foreground no-underline hover:border-foreground/30 hover:bg-muted/50",
  );
  return h.div
    .class(cn("grid gap-5"))
    .attr("data-slot", "provider-picker")
    .children(
      h.div
        .class(cn("grid gap-1"))
        .children(
          h.h2
            .class(cn("text-lg font-semibold tracking-tight"))
            .children(
              senders.size === 0
                ? "Connect your first webhook"
                : "Finish connecting your webhook",
            ),
          h.p
            .class(cn("text-sm text-muted-foreground"))
            .children(
              senders.size === 0
                ? "Choose a sender to verify its webhooks and deliver them to your app."
                : "Open a source to check its URL, signing secret and first event.",
            ),
        ),
      senders.size > 0 &&
        h.div.class(cn("flex flex-wrap gap-2")).children(
          Array.from(senders, (source) =>
            h.a
              .key(source)
              .class(
                buttonVariants({
                  variant: "outline",
                  size: "sm",
                  class: cn("max-w-full"),
                }),
              )
              .attr(
                "href",
                href(AppRoute.Source({ params: { environmentId, source } })),
              )
              .children(
                h.span
                  .class(cn("truncate"))
                  .children("Continue setup for " + source),
                Icons.ShortArrow(h),
              ),
          ),
        ),
      h.div.class(cn("grid gap-2")).children(
        senders.size > 0 &&
          h.h3
            .class(cn("text-sm font-medium"))
            .children("Connect another provider"),
        h.div.class(cn("grid grid-cols-2 gap-2 lg:grid-cols-4")).children(
          choices.map((each) =>
            h.a
              .key(each.name)
              .class(option)
              .attrs({
                href: setupLink(environmentId, "provider", each.name),
                "data-provider": each.name,
              })
              .children(ProviderMark(h, each), each.title),
          ),
          h.a
            .class(option)
            .attrs({
              href: setupLink(environmentId, "provider", "other"),
              "data-provider": "other",
            })
            .children(Icons.Webhook(h, 18), "Other provider"),
        ),
      ),
      h.div
        .class(
          cn(
            "flex flex-wrap items-center gap-x-3 gap-y-1 border-t pt-4 text-sm",
          ),
        )
        .children(
          h.span
            .class(cn("text-muted-foreground"))
            .children("Try a sample first"),
          TextLink(h, { href: setupLink(environmentId, "test") }).children(
            "Test event",
          ),
          TextLink(h, { href: setupLink(environmentId, "curl") }).children(
            "curl",
          ),
        ),
    );
};
