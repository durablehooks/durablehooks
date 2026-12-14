<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/web/brand/logo-dark.svg">
    <img src="apps/web/brand/logo.svg" width="278" alt="Durablehooks">
  </picture>
</h1>

**Durablehooks is a reliable platform for sending and receiving webhooks.**

We handle the hard parts for you, from verifying incoming signatures and
signing outgoing requests to retrying failed deliveries.

[Get started](https://durablehooks.com/docs/quickstart) · [Explore Durablehooks](https://durablehooks.com/) · [Read the docs](https://durablehooks.com/docs) · [Self-host](SELFHOST.md)

- **[Receive webhooks](https://durablehooks.com/docs/receiving)** from Stripe, GitHub or any HTTP sender. Durablehooks saves each accepted request before acknowledging it, even when your app is down.
- **[Send webhooks](https://durablehooks.com/docs/sending)** by publishing an event once. Durablehooks delivers it to every matching endpoint and tracks retries independently for each one.

## Recover a failed delivery

A Stripe `invoice.paid` event reaches analytics, but billing is down.
Durablehooks saves the event and retries billing automatically.

In the dashboard, find the invoice, inspect the payload and see how each
endpoint responded. Once you’ve fixed billing, you can replay just that
delivery.

| Endpoint  | First attempt | After replay   |
| --------- | ------------- | -------------- |
| Billing   | 503           | 204            |
| Analytics | 200           | No new request |

## Try it without an account

Run a local demo of a failed delivery and replay with Node.js 22.18 or later.

```bash
npx durablehooks@latest demo
```

## Project

[Contributing](CONTRIBUTING.md) · [Architecture](docs/architecture.md) · [Security](SECURITY.md) · [OpenSSF Scorecard](https://scorecard.dev/viewer/?uri=github.com/durablehooks/durablehooks)

The core is [Apache-2.0](LICENSE). The hosted components use the
[Elastic License 2.0](LICENSE-ELASTIC). See [Licensing](LICENSING.md) for
the file boundaries and what each licence permits.
