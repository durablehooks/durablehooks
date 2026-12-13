---
title: Workspace commands
description: Workspaces, environments and keys with the Durablehooks CLI.
---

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

`-w`, `--workspace` (or `DURABLEHOOKS_WORKSPACE`) takes the workspace's ID
when you are in more than one; `dh workspaces list` prints each one's.
`dh envs` is the same as `dh environments`, and `ls` as `list` for
workspaces, environments and keys. See [Environments and workspaces](/docs/environments) and
[API keys](/docs/api-keys).
