# Durablehooks product direction

**Webhook infrastructure you can count on.**

Durablehooks gives developers an open-source CLI to build and test a
webhook handler and a managed service to receive, verify, publish and deliver real
events. A developer can do the work in the dashboard or terminal, or give
it to a coding agent. Their application stays an ordinary HTTP endpoint.

This is the direction for product and design decisions. The
[project definition](definition.md) records the contracts we ship.

## Who we want to win over first

A developer has a feature to ship. When a customer starts a subscription,
their app needs to grant access. The provider has a webhook for that.
The developer already knows how to add a POST route.

The hard part is finding out whether the integration works. Can they
generate that event without starting a paid subscription? Does their app
reject a bad signature? If their database is unavailable, can they recover
the one failed delivery without running successful work again?

Let them inspect a webhook from any HTTP sender before choosing a handler.
Keep the same Activity screen as they move from local development to
production. One incoming webhook can have several deliveries. Let them
switch between those views without losing the webhook they are debugging.

Start with the first verified webhook reaching their app. Every extra
thing they need to learn before that moment costs us a chance to help.

## Why use it, and why pay

**Local development earns trust.** A developer should get a useful result
before signing up. Generate a signed example, inspect the response, edit
the handler and replay the same event. Try an invalid signature and a
duplicate. Make those checks repeatable in a project or an agent session.

**Managed delivery earns the subscription.** Once real events matter,
the team needs an endpoint that keeps accepting webhooks through a deploy
or an outage. They need to know what arrived, which signatures passed,
where each event went and what each endpoint returned. They should be able
to fix one failure without waiting for the provider or asking someone to
write a recovery script. We operate that infrastructure and keep the
history the team uses to investigate.

**A production failure can become a local regression test.** Start at
the failed attempt. Save a masked fixture, review it for sensitive data
and fill in synthetic values. Reproduce the bug with the same CLI used
to build the handler. Once the fix is deployed, replay just that delivery
and see the new result beside the original failure. This round trip is
where the local tool and managed service are most useful together.

Teams can also [run the open-source core](../SELFHOST.md). The hosted
service is a choice about who operates it. See the [licence map](../LICENSING.md).

## How to judge a change

| Developer's question           | What the product should make easy                                                                                                                                                             |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Can I try it now?              | Run a local example without an account, provider credentials, a public URL or a payment. Then point it at my own handler.                                                                     |
| Will it work with my provider? | Give any HTTP sender a URL. Offer automatic registration where supported. Show exactly which signature checks are available and when the app must handle authentication itself.               |
| Did it work?                   | Distinguish a generated test from a provider event, a configured check from a valid signature, and acceptance from delivery to the app.                                                       |
| Why did it fail?               | Show the destination, response, attempt history and next retry. Make the failed request reproducible locally with sensitive data protected.                                                   |
| What happens if I replay?      | Show the environment and affected destinations before sending. Let me replay one delivery and keep the original evidence.                                                                     |
| Can my agent do this?          | Give each dashboard action a CLI path with structured output and useful exit codes. Expose the same operations through MCP where safe. Keep secrets, consent and approval with the developer. |

A local simulation (`dh dev`), a managed environment forwarding to a
laptop (`dh listen`) and a production URL have different consequences.
Make the active target obvious. A local test must never quietly turn
into a production send.

## Scope

Receive webhooks and publish signed events to customers. Build around verification, delivery, inspection
and recovery. Provider integrations should remove setup work. A long
catalogue of integrations is unnecessary for a developer whose provider
can already send HTTP.

In the [Polar to Slack example](../examples/polar-slack/README.md),
Durablehooks handles the webhook. The app decides which subscriptions
matter, deduplicates repeated deliveries and formats the Slack message.
Keep that business logic in the app. A handler should be able to use its
provider's SDK and existing HTTP framework.

Publish with the customer ID, event type, stable event ID and data. Let
the app decide what happened. Durablehooks selects the subscriptions,
signs each delivery and records its attempts alongside incoming webhooks
in Activity. A publisher can safely repeat a call after a lost response.

## Show the product

Lead with an action and show the result. On the site, let a visitor
inspect an example payload, change its signature or replay a failed
delivery. On the dashboard, use their actual destinations, response
codes and timestamps. Save explanations of the underlying machinery for
the docs.

For example, show two deliveries of `invoice.paid`.

| Destination | Before replay | After replaying billing |
| ----------- | ------------- | ----------------------- |
| `billing`   | 503           | 503 → 204               |
| `analytics` | 200           | 200                     |

That is enough to explain **Replay delivery**. A 204 confirms that the
endpoint accepted the request. Only the app can confirm that it granted
access, sent a notification or made a change exactly once.

## How we will know

Watch a developer start in a blank project, once by hand and once with an
agent. Give them the public instructions and a sandbox. Count the steps
where they need help or have to read our source. Repeat with a provider
outside the built-in list and with two providers in the same app.

The milestones worth measuring are time to a valid local event, time to a
verified provider event delivered to their own app, and time to recover
a failed delivery. Then ask whether they leave real traffic connected and
come back to inspect or recover it. A demo run alone tells us little about
willingness to pay.
