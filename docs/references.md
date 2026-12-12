# Vendored repositories

`repos/` holds the source of the libraries this project builds on, as
reference material. `bun install` puts them there (or run
`bun run repos:sync`), each at exactly what the workspace catalog pins (a
release tag, or for Effect UI the commit its snapshot was built from), so
they match the code that runs. They are gitignored but searchable.

- Treat `repos/` as read-only. Do not edit it, and do not import from it:
  code imports from the normal package dependencies.
- Each tag or commit is fetched once per machine, into
  `~/.cache/durablehooks/repos/`, and copied into each checkout without
  `.git`. The copies are plain
  folders, not nested repositories, on purpose: T3 Code would give a nested
  repository a worktree of its own in every thread and initialise its
  submodules (Alchemy's are 1.6 GB). `t3.json` also tells it to leave
  `repos/` alone. Do not turn them back into clones.
- Prefer patterns, examples and APIs from the vendored source over memory,
  generated guesses or web search results. Both libraries move fast, and
  memory of them is often out of date.

### Effect

- `repos/effect/LLMS.md`: read first.
- `repos/effect/ai-docs/src/`: worked examples, by topic.
- `repos/effect/packages/effect/src/`: the source. `Schema.ts`, `http/`,
  `http-api/`, `cli/`, `crypto/`, `sql/`.
- `repos/effect/packages/*/test/`: how a module is meant to be used.

### Effect UI

- `repos/ui/LLMS.md`: read first.
- `repos/ui/ai-docs/src/10_ui/`: one worked example per topic, and under
  `fixtures/` a small app laid out the way the dashboard is.
- `repos/ui/packages/ui/src/`: the source. `Component.ts`, `Query.ts`,
  `Command.ts`, `Router.ts`, `html/`, and `testing/` for the test harness.
- `repos/ui/examples/`: runnable apps. `auth` and `routing` are the
  closest to the dashboard.

To move to a newer Effect UI, set the `@effect/ui`, `@effect/ui-kit` and
`@effect/ui-devtools` entries of the workspace catalog to the snapshots of
the newest commit of `Effect-TS/ui`, all by the same full hash, and run
`bun install`: the reference clone follows.

### Alchemy

- `repos/alchemy/examples/`: runnable projects. The closest to this one are
  `cloudflare-durable-object-sql` and `monorepo-single-stack`.
- `repos/alchemy/website/src/content/docs/`: the documentation source.
  `cloudflare/compute/durable-objects.mdx` and
  `cloudflare/compute/cross-worker-durable-object.mdx` cover the patterns
  used here.
- `repos/alchemy/packages/cloudflare/src/Workers/`: Workers, Durable Objects
  and the calls between them.
- `repos/alchemy/packages/drizzle/src/Cloudflare.ts`: Drizzle on Durable
  Object SQLite.
- `repos/alchemy/packages/integration-tests/test/Cloudflare/Workers/fixtures/`:
  small, complete examples of each binding.
