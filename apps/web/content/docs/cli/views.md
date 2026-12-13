---
title: Saved views
description: Saved views and workspace commands with the Durablehooks CLI.
---

```bash
dh views create deliveries "Failures" --search 'status=failed'
dh views list
dh views update <view-id> --name "Recent failures" --search 'status=failed&since=24h'
dh views remove <view-id>
dh invitations list
dh invitations invite teammate@example.com --role member
dh invitations get <invitation-id>
dh invitations resend <invitation-id>
dh invitations revoke <invitation-id>
dh invitations accept <invitation-id>
dh invitations decline <invitation-id>
dh usage --json
dh billing portal
dh billing checkout pro
```

Use `--workspace` to specify a workspace for usage, billing and invitation
management. Keep billing links private. `dh billing change <plan>` requires
`--workspace` and confirmation in an interactive terminal because upgrades can charge immediately. Agents can request a checkout or portal link for the owner to review.
