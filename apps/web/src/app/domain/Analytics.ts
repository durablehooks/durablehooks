/**
 * What the dashboard's product analytics may say, as pure rules
 * (`services/Analytics.ts` sends; `PostHogLayer.ts` is the SDK).
 *
 * The dashboard shows webhook bodies and headers, destinations' addresses
 * and newly issued API keys, and none of that may leave. So nothing is
 * sent that is not one of these, each built from names the code chose:
 *
 * - A page: the route's name and pattern (`/env/:environmentId/requests`),
 *   never its search, its title, or the path itself. The `/device` screen's
 *   search holds a code, an invitation's path its identifier, and a
 *   source's path the name a person gave it.
 * - A random browser identifier after opt-in, independent of accounts.
 * - A Command run: its name and the tag of the message it ended with,
 *   never its arguments or the message's fields.
 * - A defect: the component and step only.
 *
 * `outgoing` applies the wire allowlist after sanitizing SDK additions.
 */
import { Option, Schema } from "effect";
import { AppRoute, base } from "../routes.ts";

/** A page view: which screen, by name and by its address's pattern. */
export const Page = Schema.Struct({
  route: Schema.String,
  pattern: Schema.String,
});
export type Page = typeof Page.Type;

/** The page a route shows. */
export const pageOf = (route: AppRoute): Page => ({
  route: route._tag,
  pattern: AppRoute.routes[route._tag].path,
});

/**
 * A page's path as it is sent: the dashboard's base and the route's
 * pattern, `/app/env/:environmentId/requests`.
 */
export const pathOfPage = (page: Page): string =>
  page.pattern === "/" ? base : `${base}${page.pattern}`;

/**
 * Whether going from one route to the next shows another page. A change
 * of search alone (a filter, the next page of a list) is not one.
 */
export const isNewPage = (from: AppRoute, to: AppRoute): boolean =>
  AppRoute.printPath(from) !== AppRoute.printPath(to);

/** The most of an error's message that is sent. */
const maxText = 500;

/** An address with a query or a fragment, absolute or a path. */
const withQuery = /((?:https?:\/\/|\/)[^\s?#"'<>()]*)[?#][^\s"'<>()]*/g;

/** Anything shaped like a Durablehooks API key. */
const apiKey = /\bdh_[A-Za-z0-9_-]+/g;

/**
 * Text as it may leave: every address cut at its query or fragment, every
 * API key replaced, and no longer than `maxText`.
 */
export const scrubText = (text: string): string => {
  const scrubbed = text
    .replace(withQuery, "$1")
    .replace(apiKey, "dh_[redacted]");
  return scrubbed.length > maxText
    ? `${scrubbed.slice(0, maxText)}…`
    : scrubbed;
};

/** An address without its query and fragment. */
export const scrubUrl = (url: string): string => {
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
};

/** Every route's pattern, as a path of the dashboard's. */
const patterns: ReadonlySet<string> = new Set(
  Object.entries(AppRoute.routes).map(([route, { path }]) =>
    pathOfPage({ route, pattern: path }),
  ),
);

/** Whether a path is one of the dashboard's. */
const isDashboard = (path: string): boolean =>
  path === base || path.startsWith(`${base}/`);

/**
 * A path of the dashboard's as its route's pattern:
 * `/app/env/env_1/sources/stripe` is `/app/env/:environmentId/sources/:source`,
 * and one no route names is `/app/*`. What fills a pattern is an
 * identifier or a name a person chose, and neither is sent.
 */
export const patternOfPath = (path: string): string => {
  // A page view is told with its pattern already (`pathOfPage`), and
  // everything sent passes here last: a pattern is left as it is.
  if (patterns.has(path)) {
    return path;
  }
  const rest = path.slice(base.length);
  // The routes read an address under the base the router gave them:
  // `/app` in a browser, and none where no router runs, as in a test.
  const under = `${AppRoute.base()}${rest}`;
  const tag = Option.match(AppRoute.parse(under === "" ? "/" : under), {
    onNone: () => "NotFound" as const,
    onSome: (route) => route._tag,
  });
  return pathOfPage({ route: tag, pattern: AppRoute.routes[tag].path });
};

/**
 * An address as it may leave: without its query and fragment, and, where
 * it is one of the dashboard's, with its path as the route's pattern.
 * Absolute, or a path alone; any other text is returned as it is.
 */
export const scrubAddress = (value: string): string => {
  if (/^https?:\/\//i.test(value)) {
    const cut = scrubUrl(value);
    const path = cut.replace(/^https?:\/\/[^/]*/i, "");
    return isDashboard(path)
      ? `${cut.slice(0, cut.length - path.length)}${patternOfPath(path)}`
      : cut;
  }
  const path = scrubUrl(value);
  return isDashboard(path) ? patternOfPath(path) : value;
};

/**
 * An instance's path without its keys: `/App/DevicePage[device:ABCD]` is
 * `/App/DevicePage[]`. A key is whatever a parent chose to tell children
 * apart by, the `/device` screen's code among them.
 */
export const scrubPath = (path: string): string =>
  path.replace(/\[[^\]]*\]/g, "[]");

/**
 * The types of error whose message is not sent. A Schema's message quotes
 * the value it could not read, and so does a `SyntaxError` from
 * `JSON.parse`, and that value may be a webhook's body.
 */
const unspeakable = new Set(["SchemaError", "ParseError", "SyntaxError"]);

/** What `sanitize` reads and writes: an event as the SDK hands it over. */
export interface Event {
  readonly event: string;
  readonly properties?: Record<string, unknown> | undefined;
  readonly $set?: Record<string, unknown> | undefined;
  readonly $set_once?: Record<string, unknown> | undefined;
}

const scrubValues = (
  properties: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined => {
  if (properties === undefined) {
    return undefined;
  }
  const scrubbed: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(properties)) {
    scrubbed[name] = typeof value === "string" ? scrubAddress(value) : value;
  }
  return scrubbed;
};

const scrubExceptions = (list: unknown): unknown =>
  Array.isArray(list)
    ? list.map((exception: unknown) => {
        if (typeof exception !== "object" || exception === null) {
          return exception;
        }
        const each = exception as Record<string, unknown>;
        const type = typeof each["type"] === "string" ? each["type"] : "";
        const value =
          typeof each["value"] === "string"
            ? unspeakable.has(type)
              ? `${type} (its message is not sent)`
              : scrubText(each["value"])
            : each["value"];
        return { ...each, value };
      })
    : list;

/**
 * Every event as it may leave: each property that is an address loses its
 * query and fragment, and its path too where it is the dashboard's
 * (`scrubAddress`), at the top and in what is set on the person, the
 * page's title is left out, and an
 * exception's messages are scrubbed (`scrubText`). The SDK calls it last,
 * on everything it sends.
 */
export const sanitize = <E extends Event>(event: E): E => {
  const properties = scrubValues(event.properties);
  if (properties !== undefined) {
    // The SDK adds the document's title to a page view, and a title may be
    // a name a person chose (a source's) or an identifier (a request's).
    // The route says which page it was.
    delete properties["title"];
  }
  if (properties !== undefined && "$exception_list" in properties) {
    properties["$exception_list"] = scrubExceptions(
      properties["$exception_list"],
    );
  }
  return {
    ...event,
    ...(properties === undefined ? {} : { properties }),
    ...(event.$set === undefined ? {} : { $set: scrubValues(event.$set) }),
    ...(event.$set_once === undefined
      ? {}
      : { $set_once: scrubValues(event.$set_once) }),
  };
};

/** The SDK can add new properties between releases. Limit the actual wire
 * payload to the event vocabulary and the fields needed by ingestion. */
const allowed = new Set([
  "token",
  "distinct_id",
  "$lib",
  "$lib_version",
  "$process_person_profile",
  "command",
  "result",
  "outcome",
  "route",
  "route_pattern",
  "ui_component",
  "ui_failed_in",
]);
export const outgoing = <E extends Event & { uuid: string; timestamp?: Date }>(
  input: E,
) => {
  const event = sanitize(input);
  const properties = Object.fromEntries(
    Object.entries(event.properties ?? {}).filter(
      ([key, value]) =>
        allowed.has(key) &&
        (typeof value === "string" || typeof value === "boolean"),
    ),
  );
  return {
    uuid: event.uuid,
    event: event.event,
    ...(event.timestamp ? { timestamp: event.timestamp } : {}),
    properties: {
      ...properties,
      $geoip_disable: true,
      $process_person_profile: false,
    },
    $set: {},
    $set_once: {},
  };
};
