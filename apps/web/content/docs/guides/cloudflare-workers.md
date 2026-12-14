---
title: How do I receive webhooks on Cloudflare Workers?
description: Verify Shopify’s HMAC in a Worker with Web Crypto and test the route locally with valid and tampered requests.
---

Read the request body once as bytes. If you call `request.json()` first, the stream is consumed. Stringifying that object can [change the signed bytes](/blog/signatures).

## Verify a Shopify POST

Save this as `worker.js` in an empty directory. This [Worker fetch handler](https://developers.cloudflare.com/workers/runtime-apis/handlers/fetch/) checks the signature and discards the sample. Before accepting real orders, persist the verified event or enqueue it successfully before returning 204.

```js [worker.js]
export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== "/shopify")
      return new Response(null, { status: 404 });
    if (request.method !== "POST") return new Response(null, { status: 405 });
    if (!env.SHOPIFY_SECRET) return new Response(null, { status: 500 });

    const header = request.headers.get("X-Shopify-Hmac-Sha256");
    if (!header) return new Response(null, { status: 401 });
    let signature;
    try {
      signature = Uint8Array.from(atob(header), (c) => c.charCodeAt(0));
    } catch {
      return new Response(null, { status: 401 });
    }

    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(env.SHOPIFY_SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const body = await request.arrayBuffer();
    const valid = await crypto.subtle.verify("HMAC", key, signature, body);
    return new Response(null, { status: valid ? 204 : 401 });
  },
};
```

## Test locally with Wrangler

[Install dh](/docs/cli#install-the-cli). Run `dh dev shopify --to localhost:8787/shopify`. Put the generated local key in `.dev.vars` as `SHOPIFY_SECRET="..."`. Keep that file out of source control. Start `npx wrangler@4 dev worker.js --local --port 8787`.

In another terminal in the same directory, run

```bash
dh trigger shopify orders/create --dev
dh trigger shopify orders/create --dev --fault tampered
```

Expect 204 and then 401. A 404 means the path missed the handler. For a 500, check the binding name and restart Wrangler. If both requests get 401, check the local key and try the [signature verifier](/tools/signature-verifier) with synthetic data.

For a direct Shopify connection, store the [Shopify signing secret](/docs/guides/shopify) as a [Worker secret](https://developers.cloudflare.com/workers/configuration/secrets/) and register the deployed HTTPS URL ending in `/shopify`. [Test duplicate deliveries](/docs/guides/duplicates) before going live.
