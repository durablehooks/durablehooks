# dh

Read the [targeting rules](../../docs/pitfalls.md#addresses-cli-and-operator-actions). A bare `dh` can write to the hosted service. Give tests a local target and their own credentials directory. Mutating commands identify the target on stderr and keep stdout for results.

Only `main.ts` chooses Bun or Node and WebSocket. Keep commands on the API contract. See [dependency rules](../../docs/architecture.md#dependency-rules) for the HTTP adapter exception and [config changes](../../contexts/AGENTS.md#add-something-to-the-config-file) for public types.

Run `bun test apps/cli`, including Node and package tests, and the matching [journey](../../e2e/AGENTS.md) for behaviour a person sees. For a change users installing dh should hear about, run `bun changeset`, choose `durablehooks` and a patch, and commit the note per [Releases](../../CONTRIBUTING.md#releases). Staging and approving releases are separate operator actions.
