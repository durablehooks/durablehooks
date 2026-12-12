---
title: Environments and workspaces
description: Keeping production and staging apart, switching between environments, who is in a workspace, and inviting a teammate.
---

A workspace holds environments and has members. An environment has its own
ingest address, its own routing, and its own requests and deliveries:
nothing is shared between two. Use one for production and another for
staging, for instance.

Your first sign-in gives you a workspace, `Personal`, with one environment,
`production`.

See [Plans and usage](/docs/plans-and-usage) for workspace limits and how deliveries count across environments.

## Switching

The bar across the top of the dashboard names the workspace and the
environment you are in, after the mark, with a slash between them. Open the
workspace's name to choose another workspace, and the environment's name to
choose another environment of this one; each environment not linked from
a machine is listed with the short name its ingest address ends in. On a narrow window the bar wraps,
and its menu button opens the sidebar under it.

Under **Linked from a machine**, your own local environment comes first,
named **local**, whether or not you have opened it yet: see
[Developing on your machine](/docs/local-development). Other members' local
environments follow, each with its owner's name, then any environment
someone has run `dh listen` against from their computer, with the
machine's name. Each says **online** while `dh listen` is running there,
**last connected** with when, or **not connected**. On an environment a
machine listens to, the bar says the same beside its name, on every
screen.
With sign-in off, the stack's one environment is the local one, named
**local** in the bar; the bar says how its machine stands once one has
connected.

## Making an environment

Choose **New environment** from the environment menu, or open **Settings**,
then **Environments**. Give it a name, such as `staging`, and choose
**Create environment**. It has its own ingest address from the start, and no
routing.

## Members

**Settings**, **Members**, lists the people in the workspace, with each one's
**Role** and when they **Joined**. A workspace's creator is its **Owner**.
An **Admin** may invite people as an owner may; a **Member** may not.

### Inviting a teammate

As an owner or an admin, open **Settings**, **Members**. Type the person's
email address, choose a role, and choose **Invite**. You can give any role
up to your own: an admin cannot invite an owner. They are mailed a link to
join, which works for 7 days.

The invitation is listed under **Pending invitations** until it is
answered. **Send again** mails it once more, and it works for 7 days from
then; an address is mailed at most three invitations an hour. **Revoke**
asks first, then stops the link working.

If the screen says the invitation stands but its mail could not be sent,
choose **Send again** in a moment.

### Accepting an invitation

Open the link in the mail. Sign in, or create an account, with the address
the mail was sent to: the form fills it in for you, and an invited address
may create an account even where sign-up is otherwise closed. The page then
says who invited you, to which workspace and with what role. **Accept**
takes you into the workspace; **Decline** turns it down.

Signed in with another address, the link says **There is no invitation
here for this account**: choose **Sign out**, and sign in with the invited
one. An invitation that has expired, been revoked, or been answered says
so; ask whoever invited you to send it again.

:::Callout{tone="note"}
Invitations are sent from the dashboard only. Creating a workspace is done
from the CLI.
:::

## From the terminal

```bash
dh use                     # choose the environment commands act on
dh environments create staging
dh workspaces create "Acme Inc"
dh workspaces members
```

See [the CLI reference](/docs/cli#workspaces-environments-and-keys).
