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
  const link = (tag: "Requests" | "Deliveries", text: string) =>
    SegmentedLink(h, {
      current: route._tag === tag,
      href: href(
        route._tag === tag
          ? route
          : AppRoute[tag]({ params, search: { since, request } }),
      ),
    })
      .attr("aria-current", route._tag === tag ? "page" : undefined)
      .children(text);
  return Segmented(h, { label: "Group activity by" }).children(
    link("Requests", "Received"),
    link("Deliveries", "Deliveries"),
  );
};
