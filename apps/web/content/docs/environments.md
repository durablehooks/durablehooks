---
title: Environments and workspaces
description: Keeping production and staging apart, switching between environments, and who is in a workspace.
---

A workspace holds environments and has members. An environment has its own
ingest address, its own routing, and its own requests and deliveries:
nothing is shared between two. Use one for production and another for
staging, for instance.

Your first sign-in gives you a workspace, `Personal`, with one environment,
`production`.

## Switching

The top of the sidebar, down the left of the dashboard, names the workspace
and the environment you are in. On a narrow window the sidebar is a bar
across the top, and its menu button opens the rest of it. Open the workspace's name to choose another workspace, and the
environment's name to choose another environment of this one; each
environment is listed with the short name its ingest address ends in.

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
**Role** and when they **Joined**.

:::Callout{tone="note"}
Inviting someone to a workspace is not available yet, and creating a
workspace is done from the CLI.
:::

## From the terminal

```bash
dh use                     # choose the environment commands act on
dh environments create staging
dh workspaces create "Acme Inc"
dh workspaces members
```

See [the CLI reference](/docs/cli#workspaces-environments-and-keys).
