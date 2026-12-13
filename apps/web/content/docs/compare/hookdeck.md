---
title: Durablehooks vs Hookdeck
description: Compare webhook forwarding, local listeners, replay and free plan limits for incoming events.
---

If you need several developers to receive the same live event on separate machines, look at Hookdeck. If you want to reproduce a signed failure before connecting a provider, try the Durablehooks offline CLI.

## Try a Stripe webhook on port 3000

With the [Hookdeck CLI](https://hookdeck.com/docs/cli), start a listener and send a sandbox event to the supplied source URL.

```bash
hookdeck listen 3000 stripe
```

With Durablehooks, [configure the local Stripe route](/docs/guides/localhost) and generate the event yourself.

```bash
dh dev stripe --to localhost:3000/billing
```

Load the development key, start your app, then run `dh trigger stripe invoice.paid --dev`. To test live forwarding instead, [connect Stripe and start dh listen](/docs/quickstart#from-the-terminal).

## Compare the trade-offs

| Question                   | Hookdeck                                                  | Durablehooks                             |
| -------------------------- | --------------------------------------------------------- | ---------------------------------------- |
| Who gets a live event?     | Separate CLI logins can each get a copy on one connection | One listener per environment             |
| How can I retry a failure? | Inspect and replay from the CLI                           | Open Activity and replay one destination |
| Free hosted allowance      | Up to 10,000 events, one user                             | 10,000 delivery units, three members     |

A 4 KiB webhook delivered to three destinations counts as three units on Durablehooks. Model your traffic using [delivery accounting](/docs/plans-and-usage) and [Hookdeck pricing](https://hookdeck.com/pricing) before comparing bills.

## Moving an existing source

Start with a sandbox. Record the source’s filters, destinations and signing setup. Recreate each required route, send a signed test and compare the resulting requests. Check which filters your app still needs to apply. Switch one provider endpoint at a time and drain pending retries on the old connection. [Deduplicate](/docs/guides/duplicates) during the overlap.

Compared on 13 December 2026.
