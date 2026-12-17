/** Only the numeric summary and synthetic identifiers leave the server.
 * An unacknowledged request must remain eligible for retry. */
import { expect, test } from "bun:test";
import { Effect } from "effect";
import { payload, send } from "../src/ProductAnalytics.ts";

const uuid = "276b69ed-0c07-4aa1-b250-306d3a23ace9";
const body = payload("phc_synthetic", 3600000, [
  { metric: "webhooks received", count: 18432, uuid },
]);
test("a batch uses the measured hour, no profile and no visitor metadata", async () => {
  const calls: unknown[] = [];
  await Effect.runPromise(
    send("https://eu.i.posthog.com", body, (url, init) => {
      calls.push({
        url,
        headers: init.headers,
        redirect: init.redirect,
        body: typeof init.body === "string" ? JSON.parse(init.body) : null,
      });
      return Promise.resolve(new Response(null, { status: 200 }));
    }),
  );
  expect(calls).toEqual([
    {
      url: "https://eu.i.posthog.com/batch/",
      headers: { "content-type": "application/json" },
      redirect: "manual",
      body: {
        api_key: "phc_synthetic",
        batch: [
          {
            event: "webhooks received",
            uuid,
            timestamp: "1970-01-01T01:00:00.000Z",
            properties: {
              distinct_id: "aggregate-" + uuid,
              $process_person_profile: false,
              $geoip_disable: true,
              source: "server",
              count: 18432,
            },
          },
        ],
      },
    },
  ]);
});
test("empty hours send nothing and failed capture is not acknowledged", async () => {
  let calls = 0;
  const request = () => {
    calls++;
    return Promise.resolve(new Response(null, { status: 503 }));
  };
  await Effect.runPromise(
    send("https://example.test", payload("test", 0, []), request),
  );
  expect(calls).toBe(0);
  expect(
    await Effect.runPromise(
      send("https://example.test", body, request).pipe(Effect.isFailure),
    ),
  ).toBe(true);
  expect(calls).toBe(1);
});
