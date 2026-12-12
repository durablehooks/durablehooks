/**
 * Observe connections at the receiver so the test never has to race the
 * ingest server's idle timeout.
 */
import { expect } from "bun:test";
import { Effect } from "effect";
import { Acme } from "../support/Acme.ts";
import { harnessTest } from "../support/Journey.ts";

harnessTest(
  "Acme sends successive webhooks to the same address on separate connections",
  Effect.gen(function* () {
    const acme = yield* Acme;
    const ports = new Set<number>();
    using receiver = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request, server) {
        const peer = server.requestIP(request);
        if (!peer) return new Response(null, { status: 400 });
        await request.arrayBuffer();
        ports.add(peer.port);
        return new Response("ok");
      },
    });

    const { answers } = yield* acme.emit({
      to: receiver.url.href,
      text: "hello",
      count: 2,
      concurrency: 1,
    });
    expect(
      answers.map((answer) => "status" in answer && answer.status),
    ).toEqual([200, 200]);
    expect(ports.size).toBe(2);
  }).pipe(Effect.provide(Acme.local)),
);
