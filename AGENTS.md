# Agent guide

Durablehooks is a webhook platform on Cloudflare Durable Objects, written in
Effect 4. See [the product direction](docs/product.md) for the developer
experience we want. Read [the product decisions](docs/definition.md) before
changing how anything is shaped. Update them in the same PR if a decision changes.
Paths and commands in this guide start at the repository root.

## Start here

- Reviews and exploration are read-only. Report findings with evidence.
  For implementation, edit and verify the requested change. When asked to
  ship or work on a PR, follow [ship](.claude/skills/ship/SKILL.md) for
  independent review before push and CI follow-up. Opening a PR does
  not authorize merging, deploying or publishing.
- In a fresh worktree, use the Bun build pinned in `package.json`
  (`packageManager`). Run `bun install --frozen-lockfile`. See
  [setup](CONTRIBUTING.md) for installation and local services.
  `repos/` contains read-only copies of Effect, Effect UI and Alchemy.
  Use [their pinned sources](docs/references.md) for API questions.
  Restore missing copies with `bun run repos:sync`.
- Keep verification local. **Never run bootstrap or deploy Acme to test.**
  Bootstrap changes the real account and repository. A bare `dh` can act
  on the hosted service. Use a local target and isolated credentials.
- Local stacks need separate stages and ports. Read the
  [process rules](docs/pitfalls.md#deployment-and-local-processes) before
  starting a second stack or stopping one. Stop only what you started.
- Protect tenant data. Keep secrets redacted through logging, messages,
  devtools and analytics. Preserve security and privacy tests. Check
  [who may do what](docs/authorization.md) for changes to access or data
  returned across a boundary.

## Investigating a dogfood incident

For a requested investigation of our live GitHub-to-Slack integration, use
the hosted Durablehooks MCP first. Check the selected environment before
reading summaries. If a tool is missing or access fails, explain the gap
and use only an authorized customer-facing fallback. Keep local tests local.
See the [incident and weekly review guide](dogfood/mcp.md) for evidence,
voluntary feedback and the human approval boundary.

## Where to look

Read the guides for the areas you touch, including for cross-package work.
Some clients load nested instructions only when started in that directory.

| Area                                                                | Guide                                                                                                              |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Services, modules and webhook flow                                  | [Architecture](docs/architecture.md) and [how a webhook moves](docs/architecture.md#how-a-webhook-moves)           |
| Use cases, routing, providers and patterns                          | [Contexts](contexts/AGENTS.md)                                                                                     |
| Persistence, migrations and races                                   | [Adapters](adapters/AGENTS.md)                                                                                     |
| Durable Object, RPC, alarm and sockets                              | [Environment](apps/environment/AGENTS.md)                                                                          |
| CLI, Node compatibility and changesets                              | [dh](apps/cli/AGENTS.md)                                                                                           |
| Dashboard, control plane, site, docs, design and copy               | [Web](apps/web/AGENTS.md)                                                                                          |
| Integration lanes, clocks and test isolation                        | [Tests](test/AGENTS.md)                                                                                            |
| Journeys and harness                                                | [End-to-end](e2e/AGENTS.md)                                                                                        |
| Adding a Worker                                                     | [Worker recipe](docs/architecture.md#add-a-worker) and [runtime constraints](docs/pitfalls.md#workers-and-storage) |
| API, auth, operator and tenant access                               | [Authorization](docs/authorization.md) and [middleware](docs/pitfalls.md#authentication-and-middleware)            |
| Deployment configuration, signatures, billing and other known traps | [Runtime and tooling constraints](docs/pitfalls.md)                                                                |

## Dependency rules

Dependencies point inward. Apps wire adapters to ports. Contexts own the
rules and import only Effect and `packages/kernel`. Keep browser and CLI
code off server dependencies. See [the full boundaries and exceptions](docs/architecture.md#dependency-rules)
before changing imports across packages. If isolated installs or the
restricted paths lint reject an import, revisit where the code belongs.

### Effect

- Before writing Effect code, read `repos/effect/LLMS.md`.
- Model data with `Schema`: `Schema.Class` for aggregates and values,
  `Schema.TaggedClass` for events, `Schema.TaggedError` for errors, and a
  brand for every identifier. Never parse or validate by hand.
- A port is a `Context.Service`. An implementation is a `Layer`, exported as
  `layer` from the adapter's module or as a static `layer` on the service.
- Write reusable effectful functions with `Effect.fn("Service.method")`, so
  each is a span. Tag spans with the `durablehooks.*` attribute names already
  in use.
- Use `DateTime` and the `Clock`, never `Date.now()`, so tests control time.
- Errors a caller can act on are typed and in the error channel. A broken
  invariant (our own wire format failing to decode, a migration that cannot
  apply) is a defect: `Effect.orDie`.
- Import from the package entry points the docs use: `effect`,
  `effect/http`, `effect/http-api`, `effect/cli`, `effect/crypto`,
  `effect/testing`.

### Files and names

- One module per file, named for what it exports: `ReceivedRequest.ts`,
  `RequestRepository.ts`. There are no `index.ts` barrels: import
  `@durablehooks/delivery/domain/ReceivedRequest`.
- A module that defines a branded identifier exports the Schema and its type
  under one name (`RequestId`) and the generator as `generate`. Import it as
  a namespace when you need the generator: `RequestId.generate`.
- Relative imports carry the `.ts` extension.
- Every module starts with a comment saying what it is for and why it exists.
  Explain decisions a reader could not guess; do not restate the code.

## How to work

Skills live in `.claude/skills/`, shared through `.agents/skills`.
Search and harden use small Codex entry points for explicit invocation. If a
client does not list them, open the linked file directly.

- [effect-idioms](.claude/skills/effect-idioms/SKILL.md) for writing or reviewing Effect TypeScript.
- [writing-tests](.claude/skills/writing-tests/SKILL.md) for test design, changes and review.
- [bug-fix](.claude/skills/bug-fix/SKILL.md) for bugs, failed checks and flakes. Reproduce first, show the failing regression, fix the cause.
- [make-it-impossible](.claude/skills/make-it-impossible/SKILL.md) before adding a recurring rule or prohibition. Prefer architecture, types, lint or a test.
- [durable-object](.claude/skills/durable-object/SKILL.md) for storage, interleaving, alarms and recovery.
- [security-review](.claude/skills/security-review/SKILL.md) for tenant boundaries, credentials and sensitive output.
- [effect-ui](.claude/skills/effect-ui/SKILL.md) for screen work and live checks.
- [verify-change](.claude/skills/verify-change/SKILL.md) to select checks from the diff and behaviour.
- [update-templates](.claude/skills/update-templates/SKILL.md) for the standalone webhook example repositories.
- [ship](.claude/skills/ship/SKILL.md) for requested PR work, release notes and CI.
- On explicit request, [harden](.claude/skills/harden/SKILL.md) prevents one repeated mistake and [search](.claude/skills/search/SKILL.md) audits public pages against [the search ledger](docs/search.md).

## Verifying a change

Run `bun run verify:changed` after editing. It runs `bun run verify:fast`
(format check, lint, typecheck and unit tests) and selects additional
checks by path. Use `--dry-run` to inspect the plan. The default base is
the merge base with `origin/main`. Use `--base <ref>` for another branch.
The plan includes local edits and untracked files.

Use [the verification map](docs/verification.md) to cover behaviour the
paths cannot identify. Check each relevant integration file and journey.
Use the web guide for live dashboard and control plane checks. Report
what ran, anything skipped and what still needs verification.

```bash
bun run verify:fast
bun run test:integration test/integration/deliver.test.ts
bun run test:e2e e2e/journeys/local/receive.test.ts
```

`bun fmt` fixes formatting and `bun lint --fix` fixes what it can.
Run the full `bun run verify` locally only when asked or when there is
no PR to push to. CI runs the whole suite on each PR push.

**When you brief an implementation subagent,** name the files that cover
its slice. Tell it to run `bun run verify:fast` and those files, skip
`verify` and report which checks it ran. The session that pushes reads
CI. On dashboard work, start the devtools server before the subagent, so
its MCP client finds it, and tell it to check its screens with them.
