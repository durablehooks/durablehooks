/**
 * A request's event type, read from its headers and body: the table of what
 * each kind of request is read as.
 */
import { describe, expect, test } from "bun:test";
import * as EventType from "../src/domain/EventType.ts";

const json = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value));
const text = (value: string) => new TextEncoder().encode(value);
const jsonType = { "content-type": "application/json" };

describe("EventType.read", () => {
  const cases: ReadonlyArray<
    readonly [string, Record<string, string>, Uint8Array, string | null]
  > = [
    [
      "Stripe's type",
      jsonType,
      json({ type: "invoice.paid", data: {} }),
      "invoice.paid",
    ],
    [
      "GitHub's header",
      { ...jsonType, "x-github-event": "push" },
      json({ action: "opened" }),
      "push",
    ],
    [
      "GitLab's header",
      { "x-gitlab-event": "Push Hook" },
      json({}),
      "Push Hook",
    ],
    ["Gitea's header", { "x-gitea-event": "push" }, json({}), "push"],
    [
      "Bitbucket's header",
      { "x-event-key": "repo:push" },
      json({}),
      "repo:push",
    ],
    [
      "Shopify's header",
      { "x-shopify-topic": "orders/create" },
      json({ id: 1 }),
      "orders/create",
    ],
    [
      "WooCommerce's header",
      { "x-wc-webhook-topic": "order.created" },
      json({}),
      "order.created",
    ],
    [
      "a header before the body",
      { ...jsonType, "x-github-event": "issues" },
      json({ type: "x" }),
      "issues",
    ],
    [
      "the first header in the list",
      { "x-shopify-topic": "b", "x-github-event": "a" },
      json({}),
      "a",
    ],
    [
      "an empty header passed over",
      { ...jsonType, "x-github-event": "  " },
      json({ type: "t" }),
      "t",
    ],
    [
      "Calendly's event",
      jsonType,
      json({ event: "invitee.created" }),
      "invitee.created",
    ],
    [
      "PayPal's event_type",
      jsonType,
      json({ event_type: "PAYMENT.SALE.COMPLETED" }),
      "PAYMENT.SALE.COMPLETED",
    ],
    [
      "eventType",
      jsonType,
      json({ eventType: "user.created" }),
      "user.created",
    ],
    ["topic", jsonType, json({ topic: "orders" }), "orders"],
    ["type before event", jsonType, json({ event: "b", type: "a" }), "a"],
    [
      "an object passed over",
      jsonType,
      json({ event: { type: "inner" }, topic: "outer" }),
      "outer",
    ],
    ["a number is not one", jsonType, json({ type: 3 }), null],
    [
      "a nested type is not read",
      jsonType,
      json({ data: { type: "x" } }),
      null,
    ],
    [
      "an empty string passed over",
      jsonType,
      json({ type: "", event: "e" }),
      "e",
    ],
    ["trimmed", jsonType, json({ type: "  invoice.paid \n" }), "invoice.paid"],
    [
      "control characters made spaces",
      jsonType,
      json({ type: "a\nb\tc" }),
      "a b c",
    ],
    ["no content type, but a JSON object", {}, json({ type: "t" }), "t"],
    [
      "a vendor JSON type",
      { "content-type": "application/cloudevents+json; charset=utf-8" },
      json({ type: "com.example.x" }),
      "com.example.x",
    ],
    ["a JSON array", jsonType, json([{ type: "t" }]), null],
    ["not JSON though it says so", jsonType, text("{type: t}"), null],
    [
      "a form",
      { "content-type": "application/x-www-form-urlencoded" },
      text("type=t"),
      null,
    ],
    ["plain text", { "content-type": "text/plain" }, text("type"), null],
    ["an empty body", jsonType, new Uint8Array(), null],
    [
      "bytes that are not UTF-8",
      jsonType,
      new Uint8Array([0x7b, 0xff, 0x7d]),
      null,
    ],
    [
      "an inherited key is not a field",
      jsonType,
      text('{"__proto__":{"type":"x"}}'),
      null,
    ],
  ];

  for (const [name, headers, body, expected] of cases) {
    test(name, () => {
      expect(EventType.read(headers, body)).toBe(expected);
    });
  }

  test(`cut to ${EventType.maxLength} characters`, () => {
    const read = EventType.read(jsonType, json({ type: "a".repeat(500) }));
    expect(read).toHaveLength(EventType.maxLength);
  });
});
