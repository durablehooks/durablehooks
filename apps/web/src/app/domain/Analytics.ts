/**
 * What the dashboard's product analytics may say, as pure rules
 * (`services/Analytics.ts` sends; `PostHogLayer.ts` is the SDK).
 *
 * The dashboard shows webhook bodies and headers, destinations' addresses
 * and newly issued API keys, and none of that may leave. So nothing is
 * sent that is not one of these, each built from names the code chose:
 *
 * - A page: the route's name and pattern (`/env/:environmentId/requests`),
 *   never its search. The `/device` screen's search holds a code.
 * - A person: their user id, never their address or name.
 * - A Command run: its name and the tag of the message it ended with,
 *   never its arguments or the message's fields.
 * - An error: its type, its message and its stack, scrubbed of addresses'
 *   queries and of anything shaped like a key, and never a Model, props,
 *   arguments or a query's result.
 *
 * And `sanitize` is what every event goes through last, whatever PostHog
 * added on its own: no address in it keeps a query or a fragment.
 */
import { Schema } from "effect";
import { AppRoute } from "../routes.ts";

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

/** An absolute address without its query and fragment. */
export const scrubUrl = (url: string): string => {
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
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

const isAbsolute = (value: string) => /^https?:\/\//i.test(value);

const scrubValues = (
  properties: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined => {
  if (properties === undefined) {
    return undefined;
  }
  const scrubbed: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(properties)) {
    scrubbed[name] =
      typeof value === "string" && isAbsolute(value) ? scrubUrl(value) : value;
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
 * query and fragment, at the top and in what is set on the person, and an
 * exception's messages are scrubbed (`scrubText`). The SDK calls it last,
 * on everything it sends.
 */
export const sanitize = <E extends Event>(event: E): E => {
  const properties = scrubValues(event.properties);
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
