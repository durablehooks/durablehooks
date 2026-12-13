/** Consumer tests use HTTP and independent Standard Webhooks signatures. */
import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { createClient, verifyWebhook } from "../src/sdk.ts";

const environmentId = "env_00000000000000000000000000";
const event = {
  id: "inv_42",
  recipient: "acme",
  type: "invoice.paid",
  data: { amount: 42 },
} as const;
type Events = {
  "invoice.paid": { amount: number };
  "account.closed": { reason: string };
};
test("one subscription and an idempotent publication use the v1 contract", async () => {
  const received: string[] = [];
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      expect(req.headers.get("authorization")).toBe("Bearer sample");
      expect(req.method).toBe("POST");
      const path = new URL(req.url).pathname;
      const body = await req.text();
      if (path === "/v1/environments/" + environmentId + "/subscriptions") {
        expect(JSON.parse(body)).toEqual({
          recipient: "acme",
          endpoint: "main",
          url: "https://example.com/hooks",
          events: ["invoice.paid"],
        });
        return Response.json({ destination: "acme.main", version: 1 });
      }
      expect(path).toBe("/v1/environments/" + environmentId + "/events");
      received.push(body);
      if (body !== received[0])
        return Response.json(
          { _tag: "EventConflict", message: "private payload" },
          { status: 409 },
        );
      return Response.json({
        id: "req_00000000000000000000000000",
        deliveries: [],
        duplicate: received.length > 1,
      });
    },
  });
  const client = createClient<Events>({
    environmentId,
    apiKey: "sample",
    baseUrl: server.url.href,
  });
  expect(
    await client.subscribe({
      recipient: "acme",
      url: "https://example.com/hooks",
      events: ["invoice.paid"],
    }),
  ).toEqual({ destination: "acme.main", version: 1 });
  expect(await client.publish(event)).toMatchObject({
    duplicate: false,
    deliveries: [],
  });
  expect(await client.publish(event)).toMatchObject({ duplicate: true });
  expect(received.map((body): unknown => JSON.parse(body))).toEqual([
    event,
    event,
  ]);
  await expect(
    client.publish({ ...event, data: { amount: 43 } }),
  ).rejects.toMatchObject({ code: "EventConflict", status: 409 });
  await expect(client.publish({ ...event, id: "" })).rejects.toMatchObject({
    code: "InvalidEvent",
  });
  expect(received).toHaveLength(3);
});
test("signed bytes, rotation, skew and tampering", async () => {
  const body = new Uint8Array([0, 255, 10]);
  const tag = createHmac("sha256", "test")
    .update("delivery.1000.")
    .update(body)
    .digest("base64");
  const headers = new Headers({
    "webhook-id": "delivery",
    "webhook-timestamp": "1000",
    "webhook-signature": "v1,! v1," + tag,
  });
  const input = {
    headers,
    body,
    secret: "whsec_dGVzdA==",
    now: new Date(1000000),
  };
  expect(await verifyWebhook(input)).toBe("delivery");
  for (const change of [
    { body: "different" },
    { now: new Date(1301000) },
    { now: new Date(699000) },
    { secret: "bad" },
  ])
    await expect(verifyWebhook({ ...input, ...change })).rejects.toMatchObject({
      code: "InvalidSignature",
    });
});
test("refuses cleartext remote credentials", () => {
  expect(() =>
    createClient({
      environmentId,
      apiKey: "sample",
      baseUrl: "http://example.com",
    }),
  ).toThrow("HTTPS");
});

test("unknown API errors and transport failures never echo credentials or response details", async () => {
  for (const [send, code] of [
    [
      () =>
        Promise.resolve(
          Response.json(
            { _tag: "private", message: "private" },
            { status: 500 },
          ),
        ),
      "HttpError",
    ],
    [() => Promise.reject(new Error("private")), "TransportError"],
    [
      () => Promise.resolve(Response.json({ id: "private" })),
      "InvalidResponse",
    ],
  ] as const) {
    const client = createClient<Events>({
      environmentId,
      apiKey: "private",
      fetch: send,
    });
    const error = await client.publish(event).catch((e: unknown) => e);
    expect(error).toMatchObject({ code });
    expect(String(error)).not.toContain("private");
  }
});

test("an abort while reading a successful response preserves the caller's reason", async () => {
  const controller = new AbortController();
  const reason = new Error("cancelled after headers");
  const client = createClient<Events>({
    environmentId,
    apiKey: "sample",
    fetch: () =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            start(stream) {
              controller.signal.addEventListener("abort", () =>
                stream.error(reason),
              );
            },
          }),
        ),
      ),
  });
  const pending = client.publish(event, controller.signal);
  await Promise.resolve();
  controller.abort(reason);
  await expect(pending).rejects.toBe(reason);
});
