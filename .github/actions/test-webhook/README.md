# Test webhooks with Durablehooks

Catch a handler that accepts a forged webhook or rejects a valid one.
The Action serves your Node HTTP listener on loopback and sends two
requests using the published Durablehooks CLI (0.0.6). The signed request
must get a 2xx and the tampered request must get 400, 401 or 403. Check
your app's side effects separately. A status code alone cannot tell you
why the handler rejected a request.

Copy [github.mjs](github.mjs) to your repository as `github.mjs` to try
this workflow. It verifies a GitHub push using Node's built-in crypto
module. No npm dependencies, provider credentials or tunnel are needed
for the example.

```yaml
name: Webhooks
on: [push, pull_request]
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 3
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: durablehooks/durablehooks/.github/actions/test-webhook@main
        with:
          handler: github.mjs
```

## Test your app

Pin the Action to a reviewed commit for reproducible runs. Install your
app's dependencies and build it before this step. Set `handler` to a
workspace-relative module that default-exports a Node 24 HTTP request
listener, such as an Express app without `listen()`. Use isolated test
data and stub external services. The runner executes your code and the
valid request can trigger real work.

| Input      | Default     | Meaning                                     |
| ---------- | ----------- | ------------------------------------------- |
| `handler`  | Required    | Module to import after setting the test key |
| `provider` | `github`    | Built-in signing preset                     |
| `event`    | `push`      | Bundled event for that provider             |
| `path`     | `/webhooks` | HTTP path without a query or fragment       |

Read `DURABLEHOOKS_SIGNING_SECRET` from the environment in your handler.
For Stripe, set `provider: stripe` and `event: invoice.paid`. The Action
also sets `STRIPE_WEBHOOK_SECRET` for that preset. Each run installs the
CLI from npm in a temporary directory and removes the key and history
when it finishes.

## Optional badge

Once your workflow passes against your own handler, copy its status badge
from GitHub Actions and change the Markdown alt text to
`Tested with Durablehooks`. To display that label on the badge itself,
name the dedicated workflow `Tested with Durablehooks`. Link to the workflow
so readers can see the latest result. Remove the badge if you stop running
the test.

For a public repository with the workflow saved as `webhooks.yml`, replace
`OWNER/REPO` in both places with your repository name.

```md
[![Tested with Durablehooks](https://github.com/OWNER/REPO/actions/workflows/webhooks.yml/badge.svg)](https://github.com/OWNER/REPO/actions/workflows/webhooks.yml)
```
