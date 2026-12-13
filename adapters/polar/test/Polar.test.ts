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
      const send = provider.push("team", "id", "scale", 42);
      const failure = yield* Effect.flip(send);
      expect(failure.operation).toBe("usage");
      expect(JSON.stringify(failure)).not.toContain("private");
      yield* send;
      const body = {
        events: [
          {
            name: "scale-extra",
            external_id: "id",
            customer_id: "team",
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

it.effect("an unpaid subscription has ended", () =>
  Effect.gen(function* () {
    const polar = make(sandbox, (url) =>
      Promise.resolve(
        Response.json(
          url.includes("/customers/")
            ? {
                type: "team",
                id: "team",
                external_id: "ws",
                organization_id: "org",
              }
            : {
                items: [
                  {
                    id: "sub",
                    status: "unpaid",
                    ended_at: "2026-12-10T00:00:00Z",
                    customer_id: "team",
                    product_id: "pro",
                    current_period_start: "2026-11-12T01:00:00Z",
                    current_period_end: "2026-12-12T01:00:00Z",
                    cancel_at_period_end: false,
                    pending_update: null,
                  },
                ],
                pagination: { max_page: 1 },
              },
        ),
      ),
    );
    expect(yield* polar.current("team", "ws", "sub")).toEqual({
      subscription: null,
      endedAt: Date.UTC(2026, 11, 10),
    });
  }),
);

it.effect(
  "resume only reads the same open checkout for the configured team, organization and product",
  () =>
    Effect.gen(function* () {
      const session = {
        id: "saved",
        organization_id: "org",
        product_id: "pro",
        customer_id: "team",
        status: "open",
        url: "https://sandbox.polar.sh/checkout",
      };
      for (const change of [
        { id: "other" },
        { organization_id: "other" },
        { product_id: "scale" },
        { customer_id: "other" },
        { status: "confirmed" },
        { status: "expired" },
        { url: "https://example.test/checkout" },
        {},
      ]) {
        const provider = make(sandbox, (url, init) => {
          expect(url).toBe("https://sandbox-api.polar.sh/v1/checkouts/saved");
          expect(init.method).toBe("GET");
          return Promise.resolve(Response.json({ ...session, ...change }));
        });
        const result = yield* Effect.result(
          provider.checkout("team", "pro", "https://example.test", "saved"),
        );
        expect(result._tag).toBe(
          Object.keys(change).length ? "Failure" : "Success",
        );
      }
    }),
);
