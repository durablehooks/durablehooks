# Contributing

The repository runs on [Bun](https://bun.sh) alone: package manager, test
runner, formatter, linter and typechecker. There is no `typescript`
dependency.

It needs a canary build: `bun lint` is not in a Bun release yet. The exact
build is pinned in `package.json` (`packageManager`). Install the same one
with `npm install --global bun@<that version>`.

```bash
bun install
bun run verify    # format check, lint, typecheck, tests
bun fmt           # format
bun lint --fix    # lint and apply fixes
bun check         # typecheck
bun test          # tests, including the end-to-end suite
```

`bun install` also clones the Effect and Alchemy sources into `repos/`, each
at the tag of the version pinned in the workspace catalog, as reference for
coding agents (see [AGENTS.md](AGENTS.md)). The folder is gitignored, skipped
in CI, and only warns when offline. Run `bun run repos:sync` after changing
either version.

## Run it locally

```bash
bun run dev
```

This starts the whole stack on your machine, in local simulators. No
Cloudflare account is needed.

| What   | Where                 |
| ------ | --------------------- |
| Ingest | http://localhost:4400 |
| API    | http://localhost:4401 |
| Site   | http://localhost:4402 |

Wait for it to print `Done`, then, in a second terminal, start something to
deliver to:

```bash
bun scripts/receiver.ts      # prints what it is sent; listens on 3000
```

In a third, apply the routing in `durablehooks.config.ts`, send a webhook,
and look at what happened:

```bash
bun dh apply
bun dh routing               # prints the URL each source is sent to

curl -X POST http://localhost:4400/in/local/stripe \
  -H 'content-type: application/json' \
  -d '{"type":"payment_intent.succeeded"}'

bun dh deliveries list
bun dh deliveries get <delivery-id>
bun dh requests list
bun dh requests get <request-id>
```

`bun dh` runs the CLI from source, from the workspace root. Until you sign
in to a hosted API it talks to the local stack and the local environment,
`env_00000000000000000000000000`, whose ingest address is `/in/local`.
After `bun dh login`, plain commands go to the hosted environment it
selected; `--local` goes to the local stack for one command and
`bun dh use local` until you choose again. `--api-url` and `-e` (or
`DURABLEHOOKS_API_URL` and `DURABLEHOOKS_ENVIRONMENT`) name another API and
another environment, and `--json` prints the API's own encoding.

`bun run dev` runs the stack with sign-in off (`DURABLEHOOKS_AUTH=false`).
To run it locally the way it is deployed, start it yourself:

```bash
DURABLEHOOKS_SIGNUP_ALLOWLIST=you@example.com bun alchemy dev
bun dh login --api-url http://localhost:4401
```

`dh login` opens the sign-in page in your browser, where you create the
account the first time and approve the code the terminal shows.

The allowlist is addresses separated by commas. It is deployment
configuration: never write a real address into a file that is committed.

Any well-formed environment identifier works: an environment's database is
created the first time it is used. Local data is kept in `.alchemy/` and
survives a restart. Delete that folder to start empty.

A webhook posted to a source with no connection is stored and sent nowhere.
A path ending in `/fail` makes the receiver answer 500, to see a failed
delivery.

`DURABLEHOOKS_DEV_INGEST_PORT`, `DURABLEHOOKS_DEV_API_PORT` and
`DURABLEHOOKS_DEV_WEB_PORT` change the ports. The end-to-end tests use 4500,
4501 and 4502, so they can run while `bun run dev` is up.

To run a second stack beside one that is already up, give it its own stage
as well as its own ports, or the two will share state:

```bash
DURABLEHOOKS_DEV_INGEST_PORT=4600 DURABLEHOOKS_DEV_API_PORT=4601 \
  DURABLEHOOKS_DEV_WEB_PORT=4602 bun alchemy dev --stage dev_second
```

## Layout

See [AGENTS.md](AGENTS.md) for where things go and the dependency rules, and
[docs/definition.md](docs/definition.md) for what was decided and why.

Workspace packages are consumed as source: a package's `exports` point at
its `.ts` files and nothing is built. Relative imports carry the `.ts`
extension.

Dependency versions are pinned in the workspace catalog in the root
`package.json`. `bunfig.toml` refuses a version published less than three
days ago.

## Changing the database

Edit `adapters/sqlite/src/schema.ts`, then generate a migration and commit
both:

```bash
cd adapters/sqlite
bun run generate
```

Restart `bun run dev` afterwards. Never edit a migration that has been
applied anywhere.
