---
title: dh trigger and dh requests verify
description: Verifying signatures with the Durablehooks CLI.
---

```bash
dh trigger stripe                                # list Stripe's test events
dh trigger stripe payment_intent.succeeded       # send one, signed with the source's secret
dh trigger stripe invoice.paid --fault stale     # one that fails its check on purpose
dh trigger internal --as stripe charge.refunded  # Stripe's events, for a source that does not verify as Stripe

dh requests verify req_01...                     # check one held webhook again
dh requests verify --failed                      # every held webhook, until none is left
dh requests verify --failed --source stripe

dh verify --as stripe --secret-env STRIPE_WEBHOOK_SECRET \
  -H "stripe-signature: t=...,v1=..." -d @event.json --at 2026-12-01T12:00:00Z
```

`dh trigger <source> [<event>]` sends a test event from a source: the
service signs it with the source's own secret, as its provider signs, and
receives it as any webhook, marked as a test. A source that verifies as
Stripe, GitHub, Polar or Shopify is offered that provider's events (`--list`
lists them, as does naming none); `--as` chooses whose events for any
other source; with neither, it sends a small sample. `--fault` is
`tampered`, `stale`, `unsigned` or `wrong-secret`. `-d` replaces the body
and `-H` adds headers, as `dh send` takes them. It says the verdict as
`dh send` does, and exits with 1 when the event was held and no fault was
asked for.

`dh requests verify` checks held webhooks again with the secrets their
source has now, and delivers each that passes. With an id it checks one
and says what came of it; with `--failed` (and `--source` to narrow it),
every held one, a hundred at a time, and then one line such as
`Checked 50 again: 50 verified and delivered`. Either exits with 1 while
anything it checked is still held.

`dh verify` runs the service's check on your machine, with no account and
nothing sent: `--as` the provider, the headers with `-H` and the body with
`-d` exactly as they arrived, `--at` when it arrived (now if left out),
and the secret from the variable `--secret-env` names, else asked for
without echo. It prints each step, and exits with 1 if the check fails.
