# A custom analytics webhook

From this directory run `bun server.js`. In another terminal here run

```sh
dh dev posthog --to localhost:3001/analytics
dh events posthog
dh example posthog signup
dh trigger posthog signup --dev
dh scenario posthog onboarding
dh trigger --dev --data '{}'
dh inspect latest --json
```

The last trigger should get 422. Fix the body with
`dh trigger --dev --data '{"event":"signed_up","distinct_id":"example_002"}'`.
Save it with `dh fixtures save latest --name another-signup`. Review the
masked JSON under `.durablehooks/fixtures/posthog` before committing.

This is a custom destination template. Configure the sender to emit the
same shape or edit the fixtures for your actual template. The receiver is
unsigned and local only. For a real integration, configure sender authentication
first and test that an invalid request is blocked. Require delivery verification
in your app as well. Keep side effects off until both checks work. Only then use
`dh connect custom --source posthog --verify none --url https://example.com/analytics -e "$ENV_ID"`
with your own app address and give the returned ingress URL to the sender.
`--verify none` adds no signing check. It preserves a check already configured
for the source.
