# Signed invoice webhooks

Use Node 22.18+ from the repository root. The example package uses the local
build so you can test before release.

```sh
bun run build:dh
npm --prefix examples/sdk install --ignore-scripts --no-package-lock
npm --prefix examples/sdk run check
```

The check runs Express over loopback and invokes the Next.js App Router POST,
Hono app and Worker fetch handler in process. Each must accept the signed
invoice and reject the same JSON with a trailing space. No account needed.

Copy the adapter and its local imports into your app. Install `durablehooks`
and your framework. Set DURABLEHOOKS_SIGNING_SECRET privately to the
destination's signing secret. Replace the example response with your durable,
idempotent business operation. Never expose a publisher API key to a receiver.

See [publish.ts](publish.ts) for typed onboarding and publishing. To test
idempotency, start a **disposable local stack** with `bun run dev`. It disables
sign-in and sets `DURABLEHOOKS_DESTINATIONS=any` for local testing. The
default `public` policy rejects loopback receivers. Keep that protection in
production. With an HTTP receiver listening on 127.0.0.1 at /hooks, run
`node examples/sdk/local.ts <api-port> <receiver-port>`. It adds one
subscription and sends a synthetic invoice to that receiver.
