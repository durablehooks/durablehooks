---
title: dh listen
description: Listening on your machine with the Durablehooks CLI.
---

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

If a connection drops, `dh listen` resends any results that went
unacknowledged. If another attempt has taken over, the CLI warns you and
discards the late result. An older CLI may ask you to update before it
can take a replay. Update `dh` and start `dh listen` again. The delivery
stays pending until a listener takes it or its one-hour wait ends.

Once listening, it prints on standard error the signing secret of each
destination it sends to, and for each source connected to one that
verifies, what its deliveries carry; with `--json` it prints the command
that reveals the secret instead. Each delivery's line ends with `verified`
or `failed verification` when its webhook was checked.
