---
title: CLI
description: dh, the command-line client of Durablehooks. Every command, and the flags they share.
---

`dh` does what the dashboard does, from a terminal or a CI job. Its output
keeps to two rules: standard output is only the result, so `--json` prints
exactly what the API answered, and a command that changes something says on
standard error where it acted.

How to install `dh` is not covered here yet.

## Signing in

```bash
dh login --api-url <api address>   # the first time; remembered after that
dh login --no-browser              # only print the address to open
dh whoami                          # who you are, and where commands go
dh logout                          # end the session
```

`dh login` shows a code and opens the dashboard, where you sign in and
approve it. Ctrl-C stops it waiting, stores nothing, and exits with 0. A
session lasts 30 days from the last day it was used. A program uses an
[API key](/docs/api-keys) instead.

Sessions are kept in `credentials.json`, in `$DURABLEHOOKS_CONFIG_DIR`, else
`$XDG_CONFIG_HOME/durablehooks`, else `~/.config/durablehooks`. A file `dh`
cannot read, such as one a newer `dh` wrote, is never written over: commands
work as if signed out, and signing in fails, saying where the file is.

With `--json`, each prints one object:

| Command     | Prints                                                                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `dh whoami` | `principal`, who the API takes you for, as the API answers it; `apiUrl`, where commands go; `environmentId`, or `null` when none is chosen |
| `dh login`  | `apiUrl`; `signedIn`, `false` when the API has sign-in off; `email`; `environment`, the one selected, or `null`                            |
| `dh logout` | `apiUrl`, or `null` with no session; `signedOut`; `endedOnApi`, whether the API ended the session too                                      |

## Choosing where commands go

```bash
dh use                  # choose an environment from a list
dh use staging          # by name, slug or identifier
```

| Flag                  | Variable                   | What it says                                                     |
| --------------------- | -------------------------- | ---------------------------------------------------------------- |
| `--api-url`           | `DURABLEHOOKS_API_URL`     | The API. Defaults to the one `dh login` signed in to.            |
| `-e`, `--environment` | `DURABLEHOOKS_ENVIRONMENT` | The environment. Defaults to a key's own, else the one selected. |
| `--api-key`           | `DURABLEHOOKS_API_KEY`     | An API key to use instead of your session.                       |
| `--local`             |                            | Go to the stack running on this machine, for one command.        |
| `--json`              |                            | Print the result as JSON.                                        |

`dh use local` goes to the stack on this machine until `dh use` names an
environment again, keeping your session to go back to. `localhost`,
`127.0.0.1` and `[::1]` on its port are all that same stack.

## Routing

```bash
dh apply                     # apply durablehooks.config.ts
dh apply -c other.config.ts  # or another file
dh routing                   # what is applied, and each source's address
```

See [Routing](/docs/routing) and [Config file](/docs/config-file).

## Sending a test webhook

:::CodeGroup

```bash [Test event]
dh send stripe
```

```bash [Body and headers]
dh send stripe -d '{"type":"payment_intent.succeeded"}' \
  -H 'stripe-signature: t=1,v1=abc'
```

```bash [From a file]
dh send github -d @push.json   # -d - reads standard input
```

:::

`dh send` posts to the environment's ingest address as a provider would.
With no `-d`, the body is a small JSON test event. The body is sent as
`application/json` unless a `-H` sets `content-type`. `dh` asks the API
where its ingest is, so there is no address to give.

## Watching and reading

```bash
dh tail                                 # each request and delivery, until Ctrl-C
dh tail --json                          # one event per line, for a script

dh requests list                        # newest first, 50 at a time
dh requests list --source stripe --since 24h
dh requests list --deliveries failed    # or pending, or none
dh requests get req_01...               # headers and body
dh requests deliveries req_01...        # its deliveries and their attempts

dh deliveries list --status failed      # or pending, or delivered
dh deliveries list --destination app
dh deliveries get dlv_01...

dh activity --window 24h                # counts over 1h, 24h or 7d
```

`dh tail` follows the environment live, from the moment it starts: what
arrived before is what `dh requests list` is for. It prints a line for each
request as it arrives, for each attempt that failed and will be retried,
with the time of the next one, and when each delivery settles, whoever sent
it, `dh listen` included. If its connection drops, it connects again and
carries on where it left off; if it was away too long to catch up, it says
so. When more happens than it can print as it happens, it says it is
running behind, and skips ahead if it falls too far. It ends on Ctrl-C with exit code 0. An environment can be followed
by up to 32 at once; one more stops at the start, saying so.

A list shows up to 100 with `--limit`, and the next page with `--before`
and the last id shown. `--since` takes `90m`, `24h`, `7d` and the like.

## Listening on your machine

```bash
dh listen                       # send this environment's via: "listen" deliveries from here
dh listen --name desk           # what to call this machine (or DURABLEHOOKS_MACHINE)
dh listen --allow-host api.test # also send to this host, not only to this machine
dh listener                     # which machine is listening, and whether it is online
```

`dh listen` holds a connection to the environment and sends each delivery
whose destination says `via: "listen"` to its URL, from this machine, then
reports what came of it. It sends only to this machine (`localhost`,
`127.0.0.0/8`, `[::1]`) unless told `--allow-host`. It runs until Ctrl-C,
and connects again if its connection drops. One machine listens to an
environment at a time: a second `dh listen` takes over, and the first
stops, saying which machine took over. On a stack running with sign-in
off, add `--local`. See [Developing on your machine](/docs/local-development).

## Replaying

```bash
dh deliveries replay dlv_01...          # one delivery, whatever became of it
dh deliveries replay --failed           # every failed delivery
dh deliveries replay --failed --destination app --since 24h
dh requests replay req_01...            # to every destination its source goes to now
dh requests replay req_01... --destination app
```

A replay is another attempt of the same delivery. See
[Deliveries](/docs/deliveries#replay).

## Workspaces, environments and keys

```bash
dh workspaces list
dh workspaces create "Acme Inc"
dh workspaces members
dh environments list
dh environments create staging
dh keys list
dh keys create "deploy pipeline"
dh keys revoke key_01...
```

`--workspace` (or `DURABLEHOOKS_WORKSPACE`) names the workspace when you are
in more than one. See [Environments and workspaces](/docs/environments) and
[API keys](/docs/api-keys).
