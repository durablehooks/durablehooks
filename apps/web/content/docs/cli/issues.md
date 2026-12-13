---
title: dh issues
description: Issues with the Durablehooks CLI.
---

```bash
dh issues list                          # every issue, newest first, 50 at a time
dh issues list --state live             # open and acknowledged; or open, acknowledged, resolved
dh issues get iss_01...                 # its last failure, who acknowledged it, what resolved it
dh issues ack iss_01...                 # acknowledge it: it still resolves on its own
dh issues resolve iss_01...             # resolve it by hand, for good
```

An issue is a destination's failures of one kind, grouped (see
[Issues](/docs/issues)). Each line of `dh issues list` is its id, state,
destination, kind (`503`, `timed out`, `could not connect`), how many
attempts failed and deliveries were affected, and when it was last seen.
Acknowledging one already acknowledged or resolved, or resolving one
already resolved, answers it as it is. `dh tail` prints a line as an issue
opens (`!!`) and is resolved (`ok`). With `--json`, each command prints the
API's answer; a list also says how many issues are live (`live`).
`dh issues ls` is the same as `list`.
