/** Exercise each adapter with a synthetic Standard Webhooks delivery. */
import assert from "node:assert/strict";
import { once } from "node:events";
import { createHmac, randomBytes } from "node:crypto";
import { app as express } from "./express.ts";
import { app as hono } from "./hono.ts";
import { POST } from "./next.ts";
import worker from "./worker.ts";
const key = randomBytes(32);
const env = { DURABLEHOOKS_SIGNING_SECRET: "whsec_" + key.toString("base64") };
process.env.DURABLEHOOKS_SIGNING_SECRET = env.DURABLEHOOKS_SIGNING_SECRET;
const server = express.listen(0, "127.0.0.1");
try {
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const url = "http://127.0.0.1:" + address.port + "/webhooks";
  const body = '{"id":"inv_42", "type":"invoice.paid","data":{"amount":42}}';
  const ts = String(Math.floor(new Date().getTime() / 1000));
  const tag = createHmac("sha256", key)
    .update("example." + ts + "." + body)
    .digest("base64");
  const request = (body: string) =>
    new Request(url, {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "webhook-id": "example",
        "webhook-timestamp": ts,
        "webhook-signature": "v1," + tag,
      },
    });
  const handlers: Record<
    string,
    (req: Request) => Response | Promise<Response>
  > = {
    "Next.js App Router": POST,
    Hono: (req) => hono.fetch(req, env),
    Express: (req) => fetch(req),
    "Cloudflare Workers": (req) => worker.fetch(req, env),
  };
  for (const [name, handle] of Object.entries(handlers)) {
    const good = await handle(request(body));
    assert.equal(good.status, 200);
    assert.deepEqual(await good.json(), { deliveryId: "example", amount: 42 });
    const bad = await handle(request(body + " "));
    assert.equal(bad.status, 401);
    console.log(
      name.padEnd(21),
      "signed",
      good.status,
      "  modified",
      bad.status,
    );
  }
} finally {
  server.close();
}
