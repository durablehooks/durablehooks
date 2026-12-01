/**
 * Shopify's events, as its webhooks send them: the topic in
 * `x-shopify-topic`, the shop's domain, the API version, a fresh webhook
 * and event id and when it was triggered. The `x-shopify-hmac-sha256`
 * header is made by the service.
 *
 * The shop is `example-shop.myshopify.com`; an order says `"test": true`,
 * as a test order does, and its customer is at example.com.
 */
import { type Built, type Fixture, json } from "../Fixture.ts";
import type { Fresh } from "../Fresh.ts";

const shopDomain = "example-shop.myshopify.com";

/** The API version the payloads are written in. */
const apiVersion = "2024-10";

const headers = (fresh: Fresh, topic: string) => ({
  "content-type": "application/json",
  "user-agent": "Shopify-Captain-Hook",
  "x-shopify-topic": topic,
  "x-shopify-shop-domain": shopDomain,
  "x-shopify-api-version": apiVersion,
  "x-shopify-webhook-id": fresh.uuid(),
  "x-shopify-event-id": fresh.uuid(),
  "x-shopify-triggered-at": fresh.iso,
});

const event = (fresh: Fresh, topic: string, payload: unknown): Built => ({
  headers: headers(fresh, topic),
  body: json(payload),
});

/** An order of one product, paid or waiting for payment. */
const order = (fresh: Fresh, paid: boolean) => {
  const id = fresh.digits(13);
  const number = 1000 + (fresh.digits(3) % 1000);
  return {
    id,
    admin_graphql_api_id: `gid://shopify/Order/${id}`,
    name: `#${number}`,
    order_number: number,
    email: "customer@example.com",
    created_at: fresh.iso,
    updated_at: fresh.iso,
    processed_at: fresh.iso,
    currency: "USD",
    subtotal_price: "49.00",
    total_tax: "0.00",
    total_price: "49.00",
    financial_status: paid ? "paid" : "pending",
    fulfillment_status: null,
    test: true,
    line_items: [
      {
        id: fresh.digits(14),
        product_id: fresh.digits(13),
        variant_id: fresh.digits(14),
        title: "Example product",
        sku: "EXAMPLE-1",
        quantity: 1,
        price: "49.00",
      },
    ],
    customer: {
      id: fresh.digits(13),
      email: "customer@example.com",
      first_name: "Example",
      last_name: "Customer",
    },
  };
};

export const shopifyFixtures: ReadonlyArray<Fixture> = [
  {
    provider: "shopify",
    event: "orders/create",
    description: "A test order of $49.00 was placed, payment pending",
    build: (fresh) => event(fresh, "orders/create", order(fresh, false)),
  },
  {
    provider: "shopify",
    event: "orders/paid",
    description: "A test order of $49.00 was paid",
    build: (fresh) => event(fresh, "orders/paid", order(fresh, true)),
  },
  {
    provider: "shopify",
    event: "app/uninstalled",
    description: "The app was uninstalled from the shop",
    build: (fresh) => {
      const id = fresh.digits(11);
      return event(fresh, "app/uninstalled", {
        id,
        name: "Example Shop",
        email: "shop@example.com",
        domain: shopDomain,
        myshopify_domain: shopDomain,
        plan_name: "partner_test",
        country_code: "US",
        currency: "USD",
        created_at: fresh.iso,
        updated_at: fresh.iso,
      });
    },
  },
];
