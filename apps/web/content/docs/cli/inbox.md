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

## Try without signing in

Run `dh init receive` for a one-hour test URL. Send a POST to it and run
`dh inbox --guest` to inspect your requests. The inbox holds up to 20
requests. Use test data only.

To open the same inbox in your browser, choose **Try Durablehooks** on the
homepage, then **CLI & agents**. Run `dh inbox --pair` in your own terminal
and enter the code there. It gives the browser private read access, replaces
its temporary inbox and works once within five minutes. Keep it out of chat
and logs.

After signing in, choose **Keep this URL** in Activity or run
`dh inbox --keep -e <environment-id>`. Only future requests enter the
environment. Your temporary history expires separately.
