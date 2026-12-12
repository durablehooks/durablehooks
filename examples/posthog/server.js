/** A local-only receiver for an application's own PostHog destination template.
 * No provider registration, network calls or Durablehooks SDK. */
Bun.serve({
  hostname: "127.0.0.1",
  port: 3001,
  maxRequestBodySize: 5242880,
  async fetch(request) {
    if (
      request.method !== "POST" ||
      new URL(request.url).pathname !== "/analytics"
    )
      return new Response(null, { status: 404 });
    const payload = await request.json().catch(() => null);
    if (
      typeof payload?.event !== "string" ||
      typeof payload?.distinct_id !== "string"
    )
      return new Response(null, { status: 422 });
    console.log("Received analytics event");
    return new Response(null, { status: 204 });
  },
});
console.log("Listening on http://127.0.0.1:3001/analytics");
