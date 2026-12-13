---
title: CLI updates
description: Updates with the Durablehooks CLI.
---

Once a day at most, `dh` says on standard error when a newer version is
out, before a command's own output:

```text
dh 0.0.2 is out (this is 0.0.1). Update: npm install -g durablehooks
```

It asks npm in the background and never holds a command up: what it
learns, a later command says. It never does in CI (`CI` set), or when
standard error is not a terminal, so scripts and `--json` output are
unchanged. Set `DURABLEHOOKS_NO_UPDATE_CHECK=1` to turn it off.
