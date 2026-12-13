---
title: dh secrets
description: Secrets with the Durablehooks CLI.
---

```bash
dh secrets set stripe                        # asked for without echo
dh secrets set stripe --from-env STRIPE_WEBHOOK_SECRET
printf %s "$SECRET" | dh secrets set stripe -
dh secrets roll stripe --keep 24h            # a new one; the old accepted for a day
dh secrets remove stripe                     # or rm
dh secrets list                              # or ls

dh secrets reveal --destination app          # a destination's signing secret, alone
dh secrets roll --destination app --keep 7d  # a new one, printed; the old kept 7 days
```

A source's secret is the provider's, which its webhooks are checked with.
It is never an argument, so it never lands in your shell's history: it is
asked for without echo, read from standard input with `-`, or from the
variable `--from-env` names. Once set it is never shown again, only its
last four characters. `set` takes one for a source routing does not
verify yet, and says what to add to the config file; with `--keep`, set
also keeps the old secret accepted, as `roll` does.

A destination's signing secret is ours, which every delivery to it is
signed with, unless its sender sent `webhook-*` headers of its own that
are not a whole Standard Webhooks set (see
[Signed deliveries](/docs/signed-deliveries#what-a-delivery-carries)). `reveal`
and `roll --destination` print it alone on standard output, so
`$(dh secrets reveal --destination app)` is the secret and nothing else.

`--keep` takes a number and a unit of `s`, `m`, `h` or `d`, 7 days at
most. At most three secrets are accepted at once for one name. Without
`--keep`, `set` and `roll` leave the new secret the only one: every older
one stops being accepted at once, one an earlier `--keep` kept included.
