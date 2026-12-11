---
title: API keys
description: Credentials for programs, such as a CI job that applies your routing. A key works in one environment.
---

People sign in. A program, such as a CI job, uses an **API key** instead. A
key works in the environment it was made in, and no other.

## Making a key

Open **Settings**, then **API keys**. Give the key a name, such as
`deploy pipeline`, and choose **Create key**. Copy the key then: it is shown
once and cannot be read again. It starts with `dh_`.

The list shows each key's **Name**, its **State**, and when it was **Last
used**. **Revoke** stops a key at once and for good; anything using it stops
working.

## Using a key from CI

Give the key to `dh` in `DURABLEHOOKS_API_KEY`, with the API's address in
`DURABLEHOOKS_API_URL`. A key brings its environment with it, so the command
names none:

```bash
DURABLEHOOKS_API_URL=<api address> \
DURABLEHOOKS_API_KEY=$DURABLEHOOKS_API_KEY \
  dh apply
```

A step like this, run when `durablehooks.config.ts` changes, keeps an
environment's [routing](/docs/routing) in step with your repository. Keep
the key in your CI's secrets: `dh` never stores one. A key can set a
source's secret too, so the same job can run
`dh secrets set stripe --from-env STRIPE_WEBHOOK_SECRET`.

## What a key can do

A key acts on its environment's webhooks, routing, issues, alerts and
secrets as a member does: it can read every webhook received, change the
routing, replay and check webhooks again, send test events, acknowledge
and resolve [issues](/docs/issues), change who is
[alerted](/docs/issues#alerts) of them (an alert webhook's address
included), and manage the secrets. It can set, roll and
remove a source's secret, and reveal and roll a destination's
[signing secret](/docs/signed-deliveries). It can run `dh tail` and
`dh listen` against its environment. A provider's secret it cannot read
back: nobody can. So a key that leaks can read the signing secrets and sign
deliveries as Durablehooks would, set a source's secret to one of its own
choosing, so that what it forges is verified, and point alerts at a
webhook of its own: revoke it at once.

A key cannot list, create or revoke keys, manage workspaces, environments
or members, or use saved views: those need a person signed in.

Revoking stops the key, not what it read: a signing secret it revealed
still signs for its destination until that secret is rolled. So after
revoking a key that leaked, roll each destination's signing secret with
**Don't keep**, set each source's secret again, and **Replace** the alert
webhook under **Alerts** in the environment's **Settings**: it shows only
the webhook's host and last four, which a key's own address could match.

## From the terminal

```bash
dh keys create "deploy pipeline"   # prints the key, once
dh keys list
dh keys revoke key_01...
```
