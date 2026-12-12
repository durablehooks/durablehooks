/** Verify signatures, Slack retry behaviour and isolation with no external calls. */
import { expect, test } from "bun:test";
import { createHmac, randomBytes } from "node:crypto";
import { Database } from "bun:sqlite";
import { handler } from "./handler.js";

test("retries a failed Slack post and suppresses duplicates and live test messages", async () => {
  const key = randomBytes(32);
  const db = new Database(":memory:");
  const messages = [];
  const receive = handler({
    secret: "whsec_" + key.toString("base64"),
    db,
    live: true,
    post: async (text) => {
      messages.push(text);
      if (messages.length === 1) throw new Error("Slack unavailable");
    },
  });
  const event = (id, fixture, age = 0) => {
    const body = JSON.stringify({
      type: "subscription.active",
      customer: "private",
    });
    const time = String(Math.floor(Date.now() / 1000) - age);
    const signature = createHmac("sha256", key)
      .update([id, time, body].join("."))
      .digest("base64");
    return new Request("http://localhost/polar", {
      method: "POST",
      headers: {
        "webhook-id": id,
        "webhook-timestamp": time,
        "webhook-signature": "v1,other v1," + signature,
        "x-durablehooks-test": String(fixture),
      },
      body,
    });
  };
  try {
    expect((await receive(event("old", false, 600))).status).toBe(401);
    const forged = event("bad", false);
    forged.headers.delete("webhook-signature");
    expect((await receive(forged)).status).toBe(401);
    expect((await receive(event("fixture", true))).status).toBe(204);
    expect(messages).toHaveLength(0);
    for (const status of [503, 204, 204])
      expect((await receive(event("billing", false))).status).toBe(status);
    expect(messages).toEqual([
      "Subscription activated",
      "Subscription activated",
    ]);
  } finally {
    db.close();
  }
});
