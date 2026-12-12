---
title: Plans and usage
description: How Durablehooks counts billable deliveries, what each workspace plan includes, and how to check usage or change plans.
---

Open **Settings → Usage** in any environment to see the workspace's plan,
billing period and delivery count. All environments in a workspace share
one allowance. The table shows each environment's share. Deleted
environments still count toward the total for that period.

If **Usage** is missing, billing is off on this deployment. The prices,
allowances and plan limits below apply only where billing is enabled.

## Compare plans

Prices are in US dollars per workspace, before tax. Free needs no card.

|                         | Free      | Pro       | Scale     |
| ----------------------- | --------- | --------- | --------- |
| Monthly price           | $0        | $29       | $249      |
| Billable deliveries     | 10,000    | 250,000   | 3,000,000 |
| Per 100,000 extra       | See below | $8        | $6        |
| History                 | 3 days    | 30 days   | 90 days   |
| Environments            | 2         | Unlimited | Unlimited |
| Members                 | 3         | Unlimited | Unlimited |
| Retries per destination | 9         | 20        | 20        |

You can own two Free workspaces. Each member's local environment is exempt
from the environment limit. Pending invitations count toward the member
limit. If you move to a smaller plan, you keep existing members and
environments, but you can only add more when the plan has room.

## What counts as a delivery?

Each destination counts once for every 64 KiB of the webhook body,
rounded up. An empty body counts as one unit. A webhook that matches no
destination still counts once per 64 KiB.

| Webhook body | Destinations | Billable deliveries |
| ------------ | ------------ | ------------------- |
| 4 KiB        | 0            | 1                   |
| 4 KiB        | 3            | 3                   |
| 65 KiB       | 3            | 6                   |

Usage counts when Durablehooks creates a delivery, even if it later fails
or you cancel it. Retries and test events are free. A [replay](/docs/deliveries)
of an existing delivery is free too. If the replay creates a delivery for
a newly connected destination, that delivery counts.

A webhook held by [signature verification](/docs/verifying-signatures)
counts only when released.

## When you reach the allowance

Usage can take a few minutes to update. Where email is enabled, confirmed
workspace owners get warnings at 80% and 100%. If usage crosses both
thresholds between checks, only the 100% warning goes out.

**Free** resets at midnight UTC on the first day of each month. There is
no overage charge. At 11,000 billable deliveries, Durablehooks starts
refusing incoming webhooks with HTTP `429` and a `Retry-After` header.
Refused webhooks are not stored. The sender must retry them. Intake
resumes when the month changes or a paid plan takes effect.

**Pro and Scale** keep accepting webhooks past the allowance. You pay
for each extra delivery. For example, 275,000 billable deliveries on Pro
cost $31 before tax. The first 250,000 cost $29 and the extra 25,000
cost $2.

Paid allowances reset at the monthly renewal shown in **Usage**. Usage
is grouped by UTC hour. The hour in which you first subscribe is excluded
if it started before checkout completed. An hour that spans renewal
belongs to the period in which it began. Usage reported late can appear
on a later invoice.

## Change plans or cancel

A workspace owner with a confirmed email address can choose a plan in
**Settings → Usage** and continue to Polar for checkout. The owner who
starts checkout manages the subscription. Only one checkout can be open
at a time. An abandoned checkout can take about a day to expire.

- Upgrading to Scale takes effect immediately. Polar invoices the
  prorated difference. Usage already billed keeps its original rate.
- Downgrading to Pro takes effect at renewal.
- Choose **Manage billing** to open Polar's portal, update payment
  details or cancel. A scheduled cancellation keeps the plan active
  until the end date shown in **Usage**.

A failed payment leaves paid access in place while Polar retries.
When the subscription ends, Free limits apply. The previous history
limit stays in effect for 14 more days, then drops to three days.

## How long history lasts

The history window starts when a webhook arrives. Held webhooks stay
for at most seven days, or three days on Free. Pending deliveries keep
their requests until settled. If an environment exceeds its storage
ceiling, Durablehooks can remove the oldest settled requests sooner.
