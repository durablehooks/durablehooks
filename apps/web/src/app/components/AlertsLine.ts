/**
 * Whether anyone is alerted, as the Issues screen's head and the
 * Overview's failing-destination banner say it: one small link to the
 * environment's alert settings, "Set up alerts" when nobody is told and
 * "Alerts on" when someone is, with who on hover (`Alerts.summaryOf`). No
 * sentence: the link is the state and the way to change it. Nothing at
 * all until the settings are read, or if they could not be: the screen it
 * is on never waits for it or breaks for it.
 */
import type { AlertsView } from "@durablehooks/api/Alerts";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import * as Icons from "#ui/icons";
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
  return h.a
    .attrs({
      "data-slot": "alerts-line",
      title: text,
      href: href(
        AppRoute.Settings({
          params: { environmentId: options.environmentId },
          search: { section: "alerts" },
        }),
      ),
    })
    .class(
      buttonVariants({
        variant: on ? "ghost" : "outline",
        size: "sm",
        class: cn(on && "text-muted-foreground", options.class),
      }),
    )
    .children(Icons.BellRing(h, 13), on ? "Alerts on" : "Set up alerts");
};
