/** A standalone billing notification endpoint. Only the signed event type
 * determines the message. Customer fields never enter Slack or a log. */
import { createHmac, timingSafeEqual } from "node:crypto";

const messages = new Map([
  ["subscription.created", "Subscription created"],
  ["subscription.active", "Subscription activated"],
  ["subscription.cycled", "Subscription renewed"],
  ["subscription.canceled", "Subscription canceled"],
  ["subscription.revoked", "Subscription revoked"],
]);

function verified(headers, body, key) {
  const id = headers.get("webhook-id");
  const time = headers.get("webhook-timestamp");
  if (
    !id ||
    !time ||
    !/^\d+$/.test(time) ||
    Math.abs(Date.now() / 1000 - Number(time)) > 300
  )
    return false;
  const expected = createHmac("sha256", key)
    .update(id + "." + time + ".")
    .update(body)
    .digest();
  return (headers.get("webhook-signature") ?? "").split(" ").some((entry) => {
    if (!entry.startsWith("v1,")) return false;
    const value = Buffer.from(entry.slice(3), "base64");
    return value.length === expected.length && timingSafeEqual(value, expected);
  });
}

export function handler({ secret, db, post, live = false }) {
  if (!secret?.startsWith("whsec_")) throw new Error("Missing signing secret");
  const key = Buffer.from(secret.slice(6), "base64");
  if (key.length < 16) throw new Error("Invalid signing secret");
  db.run("CREATE TABLE IF NOT EXISTS sent (id TEXT PRIMARY KEY)");
  const sending = new Set();
  return async (request) => {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/polar")
      return new Response(null, { status: 404 });
    const body = Buffer.from(await request.arrayBuffer());
    if (!verified(request.headers, body, key))
      return new Response(null, { status: 401 });
    if (live && request.headers.get("x-durablehooks-test") === "true")
      return new Response(null, { status: 204 });
    let event;
    try {
      event = JSON.parse(body.toString("utf8"));
    } catch {
      return new Response(null, { status: 400 });
    }
    const message = messages.get(event?.type);
    const id = request.headers.get("webhook-id");
    if (!message || db.query("SELECT 1 FROM sent WHERE id=?").get(id))
      return new Response(null, { status: 204 });
    if (sending.has(id)) return new Response(null, { status: 503 });
    sending.add(id);
    try {
      await post(message);
      db.query("INSERT OR IGNORE INTO sent VALUES (?)").run(id);
      return new Response(null, { status: 204 });
    } catch {
      return new Response(null, { status: 503 });
    } finally {
      sending.delete(id);
    }
  };
}
