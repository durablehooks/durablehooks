---
title: dh login
description: Signing in with the Durablehooks CLI.
---

```bash
dh login                           # sign in to Durablehooks
dh login --no-browser              # only print the address to open
dh whoami                          # who you are, and where commands go
dh logout                          # end the session
```

`dh login` shows a code and opens the dashboard, where you sign in and
approve it. Told nothing, `dh` goes to Durablehooks,
`https://api.durablehooks.com`; `dh login --api-url <api address>` signs
in to another deployment instead, and is remembered. Ctrl-C stops it waiting, stores nothing, and exits with 0. A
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
| `dh logout` | `apiUrl`, the API it signed out of; `signedOut`, `false` with no session; `endedOnApi`, whether the API ended the session too              |
