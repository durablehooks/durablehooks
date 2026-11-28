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
the key in your CI's secrets: `dh` never stores one.

## From the terminal

```bash
dh keys create "deploy pipeline"   # prints the key, once
dh keys list
dh keys revoke key_01...
```
