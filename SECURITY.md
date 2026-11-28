# Security

Durablehooks stores and forwards other people's webhooks, so a flaw in it
can expose their data. If you find one, tell us privately first.

## Reporting a vulnerability

Report it through GitHub: on this repository's **Security** tab, choose
**Report a vulnerability**. Only the maintainers can see the report. If you
cannot use GitHub, email hello@durablehooks.com.

Please include what you found, how to reproduce it, and what an attacker
could do with it. Do not open a public issue or pull request until it is
fixed.

We will acknowledge a report within three working days, keep you told how
the fix is going, and credit you when it ships unless you would rather we
did not.

## What is supported

There are no releases yet: only `main` is supported, and fixes land there.

## Not a vulnerability

A stack started with `bun run dev`, or with `DURABLEHOOKS_AUTH=false`, runs
with sign-in off: anyone who can reach it can use it. That is what the
switch is for, and the README says not to put such a stack on the internet.

A stack with `DURABLEHOOKS_ALLOW_PRIVATE_DESTINATIONS=all`, as `bun run dev`
sets it, sends deliveries to any address, `localhost` and private networks
included. That is what local development needs. Unset, a stack sends only to
public addresses (docs/definition.md, "Destinations").
