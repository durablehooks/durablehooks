/**
 * The line the Issues screen and the Overview's failing-destination banner
 * say alerts with: who is told of an issue (`Alerts.summaryOf`), and a
 * link to the environment's alert settings, "Set up alerts" when nobody
 * is. Nothing at all until the settings are read, or if they could not
 * be: the screen it is on never waits for it or breaks for it.
 */
import type { AlertsView } from "@durablehooks/api/Alerts";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { TextLink } from "#ui/link";
import * as Alerts from "../domain/Alerts.ts";
import { AppRoute, href } from "../routes.ts";

export const AlertsLine = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly environmentId: EnvironmentId;
    readonly view: AlertsView | undefined;
    readonly class?: string | undefined;
  },
) => {
  if (options.view === undefined) {
    return false;
  }
  const { on, text } = Alerts.summaryOf(options.view);
  return h.p
    .attr("data-slot", "alerts-line")
    .class(cn("text-sm text-muted-foreground", options.class))
    .children(
      text,
      " ",
      TextLink(h, {
        href: href(
          AppRoute.Settings({
            params: { environmentId: options.environmentId },
            search: { section: "alerts" },
          }),
        ),
      }).children(on ? "Alert settings" : "Set up alerts"),
    );
};
