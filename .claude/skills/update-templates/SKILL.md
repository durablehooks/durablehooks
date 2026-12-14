---
name: update-templates
description: Identify and update affected standalone Durablehooks webhook templates after CLI, provider, framework or quickstart changes.
metadata:
  internal: "true"
---

# Maintain the public webhook templates

Start with the change that prompted the request. For an assessment, report
which repositories and files need attention and why. For implementation,
work in separate checkouts of the affected repositories outside this
monorepo. Check their current default branches and local instructions first.

## Pick the affected examples

| Repository                                                                                     | Event and signing preset                 | Effect to preserve                                  |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------- | --------------------------------------------------- |
| [Stripe + Next.js + Drizzle](https://github.com/durablehooks/stripe-nextjs-drizzle-webhook)    | `invoice.paid` · `stripe`                | One payment per invoice, with amount and currency   |
| [Clerk + Next.js](https://github.com/durablehooks/clerk-nextjs-webhook)                        | `user.created` · `svix`                  | One profile per user, preserving later role changes |
| [Shopify + Remix](https://github.com/durablehooks/shopify-remix-webhook)                       | `orders/paid` · `shopify`                | One fulfillment entry per paid order                |
| [Polar + Cloudflare Workers](https://github.com/durablehooks/polar-cloudflare-workers-webhook) | `order.paid` · `polar`                   | One D1 entitlement per order                        |
| [GitHub + Hono](https://github.com/durablehooks/github-hono-webhook)                           | `issues` with action `opened` · `github` | One triage entry per issue                          |
| [Resend + Bun](https://github.com/durablehooks/resend-bun-webhook)                             | `email.delivered` · `svix`               | First delivery receipt per email                    |

## Trace the change

- **CLI.** Check all six for changes to `dh dev --json`, `signingKeyFile`,
  `dh trigger --dev`, fixture input, faults, repeats or attempt statuses in
  `test.js`. For a preset change, follow the table. Check both Svix users.
  Confirm the target with `npm view durablehooks@<version> version` before
  pinning it with `npm install -D -E durablehooks@<version>`. Commit
  `package.json` and `package-lock.json` together. Flag unreleased changes
  for follow-up once the package is available.
- **Provider or SDK.** Compare the provider docs linked in `README.md` with
  `handler.js`, synthetic `fixture.json` and the headers and expected rows in
  `test.js`. Verify the original body before processing it. Keep uniqueness
  enforced by the database, including in Polar's `schema.sql`.
- **Framework or runtime.** Check both Next.js routes in `app/webhook/route.js`
  for a shared Next.js change. Remix uses `app/routes/webhook.js`, Hono and
  Bun use `server.js`, and Workers uses `worker.js` and `wrangler.jsonc`.
  Align package scripts, dependencies, lockfile, test startup and
  `.github/workflows/test.yml` with the documented runtime.
- **Quickstart.** Check the README prerequisites, commands, secret name,
  expected responses and links against the running example. If the template
  list, presets or routes change, refresh this skill too.

## Verify each affected checkout

Follow its README from a clean checkout. Run `npm ci` then `npm test`.
Keep deliveries on loopback with disposable keys, synthetic data and local
storage. Use local D1 for Polar. No provider account or deployment is needed.

Check that tampering returns 401, the first valid delivery returns 201 and
both a repeat and a newly signed delivery of the same resource return 200.
Read back the stored values and confirm exactly one row. Report checks and
gaps per repository. When asked to open PRs, link each affected repository's
PR and check CI on its latest commit.
