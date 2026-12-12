---
name: ship
description: >-
  Use when asked to open, push or finish a Durablehooks PR. Covers changesets, verification, review and CI.
---

# Ship a pull request

Confirm the base, branch, scope and existing PR. Keep unrelated edits out
of the commit. For a user-visible dh change include a patch changeset per
[Releases](../../../CONTRIBUTING.md#releases). Release approval, deployment
and merging require their own authorization.

1. Follow [verify-change](../verify-change/SKILL.md). Review the complete
   diff for behaviour, tests, privacy and docs. Include relevant failure
   and passing evidence without private data.
2. Commit and push the intended branch. Create or update one PR against
   the requested base. Use the host's PR and CI tools. Explain why the
   change is needed, how it was checked and any unverified behaviour.
3. Follow [CI](../../../docs/verification.md) through the required aggregate
   check. Use the host's watcher when available. Review the diff while CI
   runs. For a failure, read the job log and lane or process artifacts,
   reproduce the affected file and follow [bug-fix](../bug-fix/SKILL.md).
   Push the fix and check the new head. Report pending checks as pending.
4. CodeRabbit posts a review on opening, outside the required checks.
   Evaluate findings against the current code when available. Fix confirmed
   issues in the open PR. For a merged PR flag any follow-up needed.
   Do not hold a merge waiting for CodeRabbit or push merely to retrigger it.
