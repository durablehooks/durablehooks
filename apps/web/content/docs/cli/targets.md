---
title: Target selection
description: Choosing where commands go with the Durablehooks CLI.
---

```bash
dh use                  # choose an environment from a list
dh use staging          # by name, slug or identifier
```

| Flag                  | Variable                   | What it says                                                                      |
| --------------------- | -------------------------- | --------------------------------------------------------------------------------- |
| `--api-url`           | `DURABLEHOOKS_API_URL`     | The API. Defaults to the one `dh login` signed in to, else Durablehooks.          |
| `-e`, `--environment` | `DURABLEHOOKS_ENVIRONMENT` | The environment's ID (`env_...`). Defaults to a key's own, else the one selected. |
| `--api-key`           | `DURABLEHOOKS_API_KEY`     | An API key to use instead of your session.                                        |
| `--local`             |                            | Go to the stack running on this machine, for one command.                         |
| `--json`              |                            | Print the result as JSON.                                                         |

`-e` takes only an ID; `dh use` takes a name, slug or ID. With `--json`,
`dh use` prints `apiUrl`, `environmentId` and `environment`, the one
selected (`null` for the local stack).

With no flag, commands go to the API `dh login` signed in to, else to
Durablehooks itself. `dh use local` goes to the stack on this machine until
you select another environment. It keeps your sessions. After `dh use local`,
`dh use staging` uses the only saved session if there is one. With multiple
sessions it defaults to Durablehooks. To choose a specific API, run
`dh use staging --api-url https://api.example.com`. Check the API it prints.
`localhost`, `127.0.0.1` and `[::1]` on its port are all that same stack.
To develop against your own app, use your
[local environment](/docs/local-development) and `dh listen` instead.
