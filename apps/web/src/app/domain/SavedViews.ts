/**
 * Saved views as the dashboard reads them: which list an address shows
 * (`screenOf`), what of its address a view keeps (`searchOf`: what
 * narrows the list or changes what it shows, never its page or the
 * request open beside it), the address a view opens (`routeOf`), and
 * whether the list shown is a view as it was saved (`isCurrent`).
 *
 * A view's search is compared as an address reads it, so a filter at its
 * default (`since=all`), an empty search, or columns written differently
 * are the same list. A value a view keeps that the routes no longer read
 * is left out when it is opened, as an old link's would be.
 */
import {
  Direction,
  RequestOrigin,
} from "@durablehooks/delivery/domain/RequestOrigin";
import { DeliveriesFilter } from "@durablehooks/delivery/domain/DeliveriesFilter";
import { DeliveryStatus } from "@durablehooks/delivery/domain/Delivery";
import { VerificationFilter } from "@durablehooks/delivery/domain/Verification";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type {
  SavedView,
  SavedViewScreen,
} from "@durablehooks/tenancy/domain/SavedView";
import { Schema } from "effect";
import { AppRoute, type EnvironmentRoute } from "../routes.ts";
import * as Columns from "./Columns.ts";
import { Since } from "./Since.ts";

export {
  maxNameLength,
  maxPerEnvironment,
  readName,
} from "@durablehooks/tenancy/domain/SavedView";

const isDeliveriesFilter = Schema.is(DeliveriesFilter);
const isVerificationFilter = Schema.is(VerificationFilter);
const isDeliveryStatus = Schema.is(DeliveryStatus);
const isSince = Schema.is(Since);

/** The list a route shows, if it is one a view can be of. */
export const screenOf = (
  route: EnvironmentRoute,
): SavedViewScreen | undefined =>
  route._tag === "Requests"
    ? "requests"
    : route._tag === "Deliveries"
      ? "deliveries"
      : undefined;

/** Only the keys that say something, as an address leaves out the rest. */
const kept = (
  entries: ReadonlyArray<readonly [string, string | undefined]>,
): Record<string, string> =>
  Object.fromEntries(
    entries.filter(
      (entry): entry is readonly [string, string] =>
        entry[1] !== undefined && entry[1] !== "",
    ),
  );

/**
 * What of the list's address a view keeps: everything that narrows it or
 * changes what it shows, as the list reads it. Empty for a list at its
 * defaults, and for a route that is no list.
 */
export const searchOf = (route: EnvironmentRoute): Record<string, string> => {
  switch (route._tag) {
    case "Requests": {
      const { search } = route;
      const q = search.q?.trim();
      return kept([
        ["source", search.source],
        ["deliveries", search.deliveries],
        ["origin", search.origin],
        ["verification", search.verification],
        ["since", search.since === "all" ? undefined : search.since],
        ["columns", Columns.inAddress(Columns.chosen(search.columns))],
        ["q", q],
      ]);
    }
    case "Deliveries": {
      const { search } = route;
      return kept([
        ["status", search.status],
        ["direction", search.direction],
        ["destination", search.destination],
        ["since", search.since === "all" ? undefined : search.since],
      ]);
    }
    default:
      return {};
  }
};

/** Whether the list shown is at its defaults: nothing to save. */
export const atDefaults = (route: EnvironmentRoute): boolean =>
  Object.keys(searchOf(route)).length === 0;

/** The address a view opens: its list, narrowed as it was saved. */
export const routeOf = (
  environmentId: EnvironmentId,
  view: Pick<SavedView, "screen" | "search">,
): EnvironmentRoute => {
  const { search } = view;
  const text = (key: string): string | undefined => {
    const value = search[key];
    return value === undefined || value === "" ? undefined : value;
  };
  const since = text("since");
  switch (view.screen) {
    case "requests": {
      const deliveries = text("deliveries");
      const verification = text("verification");
      const origin = text("origin");
      return AppRoute.Requests({
        params: { environmentId },
        search: {
          source: text("source"),
          origin: Schema.is(RequestOrigin)(origin) ? origin : undefined,
          deliveries: isDeliveriesFilter(deliveries) ? deliveries : undefined,
          verification: isVerificationFilter(verification)
            ? verification
            : undefined,
          since: isSince(since) ? since : "all",
          columns: Columns.inAddress(Columns.chosen(text("columns"))),
          q: text("q"),
        },
      });
    }
    case "deliveries": {
      const status = text("status");
      return AppRoute.Deliveries({
        params: { environmentId },
        search: {
          status: isDeliveryStatus(status) ? status : undefined,
          direction: Schema.is(Direction)(view.search.direction)
            ? view.search.direction
            : undefined,
          destination: text("destination"),
          since: isSince(since) ? since : "all",
        },
      });
    }
  }
};

/** Two searches are the same list: the same keys, with the same values. */
const same = (
  one: Readonly<Record<string, string>>,
  other: Readonly<Record<string, string>>,
): boolean => {
  const keys = Object.keys(one);
  return (
    keys.length === Object.keys(other).length &&
    keys.every((key) => other[key] === one[key])
  );
};

/**
 * Whether the route shows the view's list as it was saved: its screen,
 * narrowed the same way, whatever page of it, with any request open.
 */
export const isCurrent = (
  view: Pick<SavedView, "screen" | "search">,
  route: EnvironmentRoute,
): boolean =>
  screenOf(route) === view.screen &&
  same(searchOf(routeOf(route.params.environmentId, view)), searchOf(route));

/**
 * Whether the view can be saved again with what the route shows: the
 * route is its list, narrowed otherwise.
 */
export const canUpdate = (
  view: Pick<SavedView, "screen" | "search">,
  route: EnvironmentRoute,
): boolean => screenOf(route) === view.screen && !isCurrent(view, route);
