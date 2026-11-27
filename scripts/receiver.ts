/**
 * A stand-in for your app while developing: an HTTP server that prints every
 * request it is sent and answers 200. Point a destination at it to watch
 * deliveries arrive.
 *
 *   bun scripts/receiver.ts          # listens on 3000
 *   PORT=3001 bun scripts/receiver.ts
 *
 * A request to a path ending in `/fail` is answered with 500, to see a
 * failed delivery.
 */
const port = Number(process.env["PORT"] ?? 3000);

Bun.serve({
  port,
  fetch: async (request) => {
    const url = new URL(request.url);
    const body = await request.text();
    console.log(`\n${request.method} ${url.pathname}${url.search}`);
    for (const [name, value] of request.headers) {
      console.log(`  ${name}: ${value}`);
    }
    if (body !== "") {
      console.log(`\n${body}`);
    }
    return url.pathname.endsWith("/fail")
      ? new Response("the receiver was asked to fail", { status: 500 })
      : new Response("received\n");
  },
});

console.log(`receiver listening on http://localhost:${port}`);
