/**
 * One history, grouped by arrival or by destination. Carry the open trace
 * and time range across views. List cursors and filters belong to one
 * grouping only, so a switch starts at the newest row in that grouping.
 */
import type { Html } from "@effect/ui/html";
import { Segmented, SegmentedLink } from "#ui/segmented";
import { AppRoute, href } from "../routes.ts";

type ActivityRoute = Extract<
  typeof AppRoute.Type,
  { _tag: "Requests" | "Deliveries" }
>;

export const ActivitySwitch = <M>(h: Html.H<M>, route: ActivityRoute) => {
  const {
    params,
    search: { since, request },
  } = route;
  const direction =
    route._tag === "Deliveries"
      ? route.search.direction
      : route.search.origin === "outgoing"
        ? "outgoing"
        : route.search.origin
          ? "incoming"
          : undefined;
  const link = (tag: "Requests" | "Deliveries") =>
    href(
      route._tag === tag
        ? route
        : tag === "Requests"
          ? AppRoute.Requests({
              params,
              search: { since, request, origin: direction },
            })
          : AppRoute.Deliveries({
              params,
              search: { since, request, direction },
            }),
    );
  return ActivityTabs(
    h,
    route._tag === "Deliveries",
    link("Requests"),
    link("Deliveries"),
  );
};

export const ActivityTabs = <M>(
  h: Html.H<M>,
  deliveries: boolean,
  eventsHref: string,
  deliveriesHref: string,
) => {
  const tab = (current: boolean, url: string, text: string) =>
    SegmentedLink(h, { current, href: url })
      .attr("aria-current", current ? "page" : undefined)
      .children(text);
  return Segmented(h, { label: "Group activity by" }).children(
    tab(!deliveries, eventsHref, "Events"),
    tab(deliveries, deliveriesHref, "Deliveries"),
  );
};
