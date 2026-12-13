---
title: dh alerts
description: Alerts with the Durablehooks CLI.
---

```bash
dh alerts get                                  # who is told: mail, and the webhook by its host and last four
dh alerts set --mail on                        # enable email alerts, or use --mail off to stop
printf %s "$SLACK_WEBHOOK_URL" | dh alerts set --webhook-url   # set the webhook, read from standard input
dh alerts set --webhook-url                    # at a terminal: asked for, without echo
dh alerts set --webhook-url --from-env SLACK_WEBHOOK_URL   # in CI: read from that variable
dh alerts remove-webhook                       # stop posting alerts to the webhook
dh alerts test                                 # send a test alert to everyone who is told
```

Alerts tell people when an issue opens and when it is resolved (see
[Alerts](/docs/issues#alerts)). `--webhook-url` takes no value: the address is a
secret (a Slack incoming webhook's is what lets anyone post to the
channel), so it is never typed on the command line, and never printed
back: `dh alerts get` shows its host and last four characters. It can be
given with `--mail` in one `set`. Mail is available when the service sends email and there are eligible recipients.
Only verified addresses receive alerts. In a shared environment, alerts go to
workspace members. In a local environment, only its owner receives them. With `--json`, each
command prints the API's answer.
