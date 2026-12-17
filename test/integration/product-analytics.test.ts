import { expect, test } from "bun:test";
import {
  Workerd,
  WorkerdLive,
} from "@alchemy.run/cloudflare-runtime/core/workerd/Workerd";
import { BunServices } from "@effect/platform-bun";
import { Effect } from "effect";
import { payload, send } from "../../apps/admin/src/ProductAnalytics.ts";

// Bun accepts redirect modes that workerd rejects before sending a request.
// Run the exporter's fetch options through workerd with a local outbound service.
test("the Worker can send an analytics batch and refuses to follow redirects", async () => {
  const program = Effect.gen(function* () {
    const runtime = yield* Workerd;
    const worker = (esModule: string) => ({
      compatibilityDate: runtime.compatibilityDate,
      modules: [{ name: "main.js", esModule }],
    });
    const ports = yield* runtime.serve({
      sockets: [
        {
          name: "http",
          address: "127.0.0.1:0",
          http: {},
          service: { name: "sender" },
        },
      ],
      services: [
        {
          name: "sender",
          worker: {
            ...worker(`export default { async fetch(request) {
            const { url, init } = await request.json();
            return fetch(url, init);
          }}`),
            globalOutbound: { name: "ingest" },
          },
        },
        {
          name: "ingest",
          worker: worker(`export default { fetch(request) {
          return request.url === "https://redirect.test/batch/"
            ? Response.redirect("https://accepted.test/batch/", 307)
            : new Response(null, { status: 204 });
        }}`),
        },
      ],
    });
    const body = payload("phc_test", 3600000, [
      { metric: "page requests", count: 1, uuid: crypto.randomUUID() },
    ]);
    const request = (url: string, init: RequestInit) =>
      fetch(`http://127.0.0.1:${ports.http}`, {
        method: "POST",
        redirect: "manual",
        signal: init.signal ?? null,
        body: JSON.stringify({ url, init: { ...init, signal: undefined } }),
      });
    yield* send("https://accepted.test", body, request);
    expect(
      yield* Effect.flip(send("https://redirect.test", body, request)),
    ).toBe("PostHog returned HTTP 307");
  });
  await Effect.runPromise(
    program.pipe(
      Effect.scoped,
      Effect.provide(WorkerdLive),
      Effect.provide(BunServices.layer),
    ),
  );
});
