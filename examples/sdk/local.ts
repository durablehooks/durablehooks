/** Smoke test for a disposable sign-in-off local stack and a local receiver. */
import assert from "node:assert/strict";
import { createClient, DurablehooksError } from "durablehooks/sdk";
const [apiPort, receiverPort] = process.argv.slice(2);
assert(apiPort && receiverPort, "Provide local API and handler ports");
const client = createClient<{ "invoice.paid": { amount: number } }>({
  baseUrl: "http://localhost:" + Number(apiPort),
  environmentId: "env_00000000000000000000000000",
  apiKey: "local-only",
});
const recipient = "demo-" + crypto.randomUUID().slice(0, 8);
const subscription = await client.subscribe({
  recipient,
  url: "http://127.0.0.1:" + Number(receiverPort) + "/hooks",
  events: ["invoice.paid"],
});
console.log("Subscribed", subscription.destination);
const event = {
  recipient,
  id: "inv_42",
  type: "invoice.paid",
  data: { amount: 42 },
} as const;
const first = await client.publish(event);
assert.equal(first.deliveries.length, 1);
assert.equal(first.duplicate, false);
console.log("Published", event.type, "·", first.deliveries.length, "delivery");
const second = await client.publish(event);
assert.equal(second.duplicate, true);
assert.deepEqual(first.deliveries, second.deliveries);
console.log("Retried", event.id, "· same delivery");
await assert.rejects(
  client.publish({ ...event, data: { amount: 43 } }),
  (e) =>
    e instanceof DurablehooksError &&
    e.code === "EventConflict" &&
    e.status === 409,
);
console.log("Changed amount · 409 EventConflict");
