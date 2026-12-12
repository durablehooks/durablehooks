# Polar subscription events to Slack

This Bun app is a normal HTTP destination. It verifies Standard Webhooks,
sends one of five fixed messages and stores successful message IDs in
SQLite. It never reads or changes Durablehooks billing state. The existing
billing webhook stays in place.

## Run a sandbox in one terminal

From a checkout with dependencies installed, use the repository’s Bun version. No global CLI install is needed.

```sh
bun examples/polar-slack/sandbox.js
```

The demo starts the handler on an available loopback port and uses `dh`
to send a signed event. The simulated Slack endpoint fails once. Watch the
same delivery recover on replay, then prove that a duplicate and a tampered
request create no more messages. The demo uses an isolated temporary
project and removes it on exit. It needs no account or provider credentials.

## Try it offline

From this folder, with the new CLI on your path, run

```sh
dh dev polar --to localhost:3000/polar
export KEY_FILE="$(dh dev --json | bun -e 'console.log((await Bun.stdin.json()).signingKeyFile)')"
bun server.js
```

The server prints previews by default. In a second terminal in this folder run

```sh
dh trigger polar subscription.active --dev --repeat 2
dh inspect latest --json
dh replay latest
dh trigger polar subscription.active --dev --fault tampered
dh scenario polar subscription-lifecycle
```

The repeat and replay produce a single preview between them. The tampered
request returns 401 and the command exits 1. The scenario uses fresh
message IDs and the same subscription. Run `bun test handler.test.js` to
exercise a failed Slack post, retries and the live test guard offline.

## Deliver through Durablehooks

1. Create a Slack incoming webhook for a sandbox channel. Supply its URL
   as `SLACK_SANDBOX_URL` through your process's secret store. Never put
   this URL in a destination or a repository. Restart the example.
2. Sign in with `dh login`, run
   `export ENV_ID="$(dh environments local --id)"`. This environment is hosted
   and visible to other workspace members. Check `dh providers -e "$ENV_ID"`.
3. Run the following commands from the same directory. Approve the link in
   a browser, then check the route before starting the listener.

```sh
dh connect polar --oauth --mode sandbox --listen --destination notifications \
  --url http://127.0.0.1:3000/polar -e "$ENV_ID"
dh routing -e "$ENV_ID"
dh listen -e "$ENV_ID"
```

4. Use the destination signing secret from the listener as
   `DURABLEHOOKS_SIGNING_SECRET` for the example. Unset `KEY_FILE` and
   restart the app. Keep the listener running. Send a managed test with
   `dh trigger polar subscription.active --hosted -e "$ENV_ID" --wait --json`.
   Verify the Slack post, its timeline and a genuine Polar sandbox event.
   Replay the same delivery and confirm Slack receives no second post.
   A listener delivery gets one attempt. Managed HTTP destinations support
   automatic retries.

## Before using real billing events

Use a separate production environment, HTTPS endpoint, Slack incoming
webhook and persistent database. The example binds to loopback and needs
an HTTPS reverse proxy. Set `MODE=live`, `SLACK_LIVE_URL` and that
destination's own signing secret. Keep the source exclusively for Polar
with verification enforced. Confirm the environment and destination
before approving a separate production Polar subscription. Never replace
the platform's own billing endpoint.

Live mode skips deliveries marked as tests. The header is a convenience.
Separate secrets, environments and channels isolate live traffic. Restrict
who can trigger or replay events. Run one process per SQLite file. A crash
between posting and saving, or a timeout after Slack accepted a message,
can still duplicate a notification. The database retains successful IDs
until you remove them. This example is for notifications only.
