---
title: How do I test webhooks in GitHub Actions?
description: Run signed Stripe requests on the GitHub runner and fail the job on a missing route, a duplicate credit or an accepted forgery.
---

Start the app and the webhook sender in the same job. They can reach each other on localhost. You don’t need a public runner URL, a Stripe account or a production signing secret.

## Prepare the test app

Run `npm install --save-dev --save-exact durablehooks@0.0.6` and commit the lockfile. Adapt these two npm scripts to your app before adding the workflow.

- `start:test` starts the server with a fresh database and external sends disabled. Serve `GET /ready` once the database is ready. Verify `POST /billing` using [the raw body](/docs/guides/stripe) and `STRIPE_WEBHOOK_SECRET`.
- `assert:one-credit` reads the same database and exits nonzero unless exactly one invoice credit exists. If a queue applies credits, wait for the worker to finish first.

## Run the workflow

Save this as `.github/workflows/webhooks.yml`. The [Node.js job](https://docs.github.com/en/actions/tutorials/build-and-test-code/nodejs) reads a disposable key from a file. Keep shell tracing off and exclude the session directory from artifacts.

```text [webhooks.yml]
name: Webhooks
on: [pull_request]
permissions:
  contents: read
jobs:
  stripe:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@v6
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: npm ci
      - run: |
          set -eu
          dh=./node_modules/.bin/dh
          key=$("$dh" dev stripe --to localhost:3000/billing --json | jq -er .signingKeyFile)
          STRIPE_WEBHOOK_SECRET=$(cat "$key") npm run start:test &
          server=$!
          trap 'kill "$server" || true' EXIT
          curl -fsS --retry 15 --retry-connrefused --retry-delay 1 http://localhost:3000/ready
          "$dh" trigger stripe invoice.paid --dev --repeat 2
          npm run assert:one-credit
          "$dh" trigger stripe invoice.paid --dev --fault tampered
          npm run assert:one-credit
```

## Why did the job fail?

A refused connection points to startup or the port. A 404 means the runner reached a server but missed the route. The first trigger requires two 2xx responses. The tampered trigger expects 400, 401 or 403. Check the rejection reason in the test app so a validation error cannot mask a missing signature check.

If the first assertion finds two credits, [test the transaction under concurrent delivery](/docs/guides/duplicates). Keep [real provider deliveries](/docs/local-development#receive-real-webhooks) in a separate test.
