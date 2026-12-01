/**
 * A request's event type: what kind of thing happened, in the sender's own
 * words (`invoice.paid`, `push`, `orders/create`), so a list can say what
 * each webhook is about without anyone opening it.
 *
 * It is read once, when the request is received, and stored with it: a
 * request never changes, so neither does what it says it is. The rule is
 * short and fixed, so a person can predict it:
 *
 * 1. A provider's own header, from a short list of providers that name the
 *    event in one (`headerNames`). The first of them the request carries
 *    wins.
 * 2. Otherwise, for a body that is a JSON object (a JSON content type, or a
 *    body that starts as one), the first of a few top-level fields that is
 *    a string (`bodyFields`): Stripe, Svix and Standard Webhooks senders
 *    say `type`, others `event` or `event_type`.
 *
 * Only a string is an event type: a field that is an object, a number or
 * empty is passed over. What is read is trimmed, its control characters
 * made spaces (so a terminal's line or a table's row stays one line), and
 * cut to `maxLength` characters. `null` when nothing says.
 */
import type { Headers } from "./ReceivedRequest.ts";

/** The longest event type kept, in characters. */
export const maxLength = 200;

/**
 * The headers that name an event, each its provider's documented one, in
 * the order they are read.
 */
export const headerNames = [
  // GitHub: `push`, `pull_request`; the action is in the body.
  "x-github-event",
  // GitLab: `Push Hook`, `Merge Request Hook`.
  "x-gitlab-event",
  // Gitea and Forgejo: `push`.
  "x-gitea-event",
  // Bitbucket: `repo:push`, `pullrequest:created`.
  "x-event-key",
  // Shopify: `orders/create`.
  "x-shopify-topic",
  // WooCommerce: `order.created`.
  "x-wc-webhook-topic",
] as const;

/**
 * The top-level fields of a JSON body that name an event, in the order
 * they are read: Stripe, Svix, Standard Webhooks, Clerk and Resend say
 * `type`; Calendly `event`; PayPal and Paddle `event_type`.
 */
export const bodyFields = [
  "type",
  "event",
  "event_type",
  "eventType",
  "topic",
] as const;

// Runs of control characters, newlines included, which would break a line.
// eslint-disable-next-line no-control-regex
const controls = /[\u0000-\u001f\u007f]+/g;

/** What a value is kept as: tidied, cut, or `null` for nothing at all. */
const tidy = (value: unknown): string | null => {
  if (typeof value !== "string") {
    return null;
  }
  const text = value.replace(controls, " ").trim();
  if (text === "") {
    return null;
  }
  return text.length > maxLength ? text.slice(0, maxLength).trimEnd() : text;
};

const decoder = new TextDecoder("utf-8", { fatal: true });

/** `{`, after any whitespace: a body that starts as a JSON object. */
const startsAsObject = (body: Uint8Array): boolean => {
  for (const byte of body) {
    // Space, tab, line feed, carriage return.
    if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d) {
      continue;
    }
    return byte === 0x7b;
  }
  return false;
};

/** `application/json`, `application/cloudevents+json`, `text/json`. */
const saysJson = (contentType: string | undefined): boolean =>
  contentType !== undefined &&
  /^[^;]*[/+]json\s*(;|$)/i.test(contentType.trim());

/** The body as a JSON object, or `undefined` when it is not one. */
const objectOf = (
  body: Uint8Array,
  contentType: string | undefined,
): Record<string, unknown> | undefined => {
  if (!saysJson(contentType) && !startsAsObject(body)) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(decoder.decode(body));
    return typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};

/** A request's event type, from its headers and then its body, or `null`. */
export const read = (headers: Headers, body: Uint8Array): string | null => {
  for (const name of headerNames) {
    const found = tidy(headers[name]);
    if (found !== null) {
      return found;
    }
  }
  const object = objectOf(body, headers["content-type"]);
  if (object === undefined) {
    return null;
  }
  for (const field of bodyFields) {
    if (Object.hasOwn(object, field)) {
      const found = tidy(object[field]);
      if (found !== null) {
        return found;
      }
    }
  }
  return null;
};
