---
title: dh inbox
description: Capturing webhooks with the Durablehooks CLI.
---

```bash
dh inbox          # a URL to send webhooks to, before anything is set up
dh inbox --json   # { url, source, environmentId, routingVersion, mode: "capture" }
```

`dh inbox` prints the environment's capture URL, the same one
**Activity** shows: the ingest address with a source routing does not use
yet (`inbox`, else `inbox-2`, and so on). It only reads; it changes
nothing. The inbox stores webhooks without forwarding or verifying them.
Connecting the source routes only new webhooks. To forward an earlier
request, [replay it](/docs/cli/replay).

The command prints capture instructions to standard error and points to
`dh connect --help` rather than a command to paste, since a pasted one
would not carry the environment `dh inbox` was given. If `dh --help` does not list `inbox`, copy the URL from the
dashboard instead.
