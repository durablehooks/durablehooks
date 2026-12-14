---
name: verify-change
description: >-
  Choose and run focused Durablehooks checks for a diff, including integration files, end-to-end journeys and manual checks.
metadata:
  internal: "true"
---

# Verify a change

Run `bun run verify:changed --dry-run` from the root. For a stacked branch
pass `--base <parent-ref>`. Review the paths and commands against
[the verification map](../../../docs/verification.md). A filename can
suggest an integration file but cannot tell which promise changed.

Run `bun run verify:changed` with the same base. It stops at the first
failure. Follow [bug-fix](../bug-fix/SKILL.md) on failure. Add the checks
the diff needs beyond the plan, especially for shared endpoints, renamed
or deleted tests, UI interactions and command output. Run integration
files and journeys individually. For example, a change to webhook receipt
and its HTTP answer needs both `test/integration/receive.test.ts` and
`e2e/journeys/local/receive.test.ts`.

Report completed checks, manual evidence and remaining gaps. CI is the
full run. The planner never deploys bootstrap or publishes a package.
