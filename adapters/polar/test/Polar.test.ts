import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Redacted } from "effect";
import { make, type Settings } from "../src/Polar.ts";

const sandbox: Settings = {
  token: Redacted.make("test-token"),
  sandbox: true,
  organization: "org",
  products: { pro: "pro", scale: "scale" },
  events: { pro: "pro-extra", scale: "scale-extra" },
};

it.effect(
  "an ambiguous send retries the same quantity and id, and accepts the duplicate",
  () =>
    Effect.gen(function* () {
      const attempts: unknown[] = [];
      const provider = make(sandbox, (url, init) => {
        expect(url).toBe("https://sandbox-api.polar.sh/v1/events/ingest");
        if (typeof init.body !== "string") throw new Error("Expected JSON");
        attempts.push(JSON.parse(init.body) as unknown);
        return Promise.resolve(
          attempts.length === 1
            ? new Response("private", { status: 503 })
            : Response.json({ inserted: 0, duplicates: 1 }),
        );
      });
      const send = provider.push("workspace", "id", "scale", 42);
      const failure = yield* Effect.flip(send);
      expect(failure.operation).toBe("usage");
      expect(JSON.stringify(failure)).not.toContain("private");
      yield* send;
      const body = {
        events: [
          {
            name: "scale-extra",
            external_id: "id",
            external_customer_id: "workspace",
            metadata: { quantity: 42 },
          },
        ],
      };
      expect(attempts).toEqual([body, body]);
    }),
);
it.effect(
  "a link to another customer or an unexpected origin cannot redirect a payer",
  () =>
    Effect.gen(function* () {
      for (const response of [
        { customer_id: "other", url: "https://sandbox.polar.sh/payment" },
        {
          customer_id: "team",
          url: "https://sandbox.polar.sh.example.test/payment",
        },
      ]) {
        const provider = make(sandbox, () =>
          Promise.resolve(Response.json(response)),
        );
        expect(
          (yield* Effect.flip(
            provider.checkout("team", "pro", "https://example.test"),
          ))._tag,
        ).toBe("PaymentFailure");
      }
    }),
);
