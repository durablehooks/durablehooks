/**
 * Shopify: `X-Shopify-Hmac-Sha256: <base64>`, the HMAC-SHA256 of the body
 * under the app's client secret, or for a webhook made in a store's admin
 * the key shown there. No timestamp.
 *
 * Shopify publishes no example with its secret, so the example's signature
 * was computed with `node:crypto`, apart from the code under test.
 */
import type { Preset } from "../Preset.ts";

export const shopify: Preset = {
  name: "shopify",
  title: "Shopify",
  pattern: "hmac",
  settings: {
    algorithm: "sha256",
    encoding: "base64",
    signature: { header: "x-shopify-hmac-sha256" },
    signed: ["body"],
  },
  secret: {
    label: "Client secret",
    looksLike: "a long string of letters and digits",
    foundAt:
      "for an app, its Client credentials in the Dev Dashboard; for a webhook made in the store's admin, Settings, Notifications, Webhooks, under the list of webhooks",
  },
  addressAt: "Settings, Notifications, Webhooks, Create webhook, URL",
  hints: {
    NoMatch:
      "An app's webhooks are signed with its client secret, not an access token; a webhook made in the store's admin is signed with the key shown below its list of webhooks.",
  },
  example: {
    from: "computed with node:crypto: Shopify publishes no signed example",
    secret: "shpss_example_app_secret",
    at: "2025-01-01T00:00:00Z",
    headers: {
      "x-shopify-hmac-sha256": "Pkjpl1OJ9gqYrW1lyJQrFwhMiXeTvMwvcevM3CSeVlg=",
    },
    body: '{"id":820982911946154508,"email":"jon@example.com"}',
  },
};
