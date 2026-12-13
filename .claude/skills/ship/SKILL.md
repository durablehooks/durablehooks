---
name: ship
description: >-
  Use when asked to open, push or finish a Durablehooks PR. Covers changesets, verification, CI and CodeRabbit follow-up in the originating thread.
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
3. Stay responsible for both [CI](../../../docs/verification.md) and
   CodeRabbit in this thread. Read existing reviews, inline threads and PR
   comments immediately and on every wake. Check the required aggregate
   on the latest head. For failures, read the job log and artifacts,
   reproduce the affected file and follow [bug-fix](../bug-fix/SKILL.md).
4. Check inline findings and the collapsed sections of CodeRabbit's Quiet
   review against the current code. Judge impact by the failure a user
   could hit. A minor finding can still expose a delivery race or a tenant
   data leak. Make clear, low-risk fixes within scope, run the relevant
   checks and push the fixes together. Recheck CI on the new head.
5. Use judgment on minor suggestions. Fold worthwhile polish into an
   existing fix. Optional suggestions alone need no push or extra review
   round. Explain dismissed or superseded findings with evidence, grouping
   related suggestions. For a product choice, risky change or wider scope,
   ask the user in this thread with a recommendation and trade-offs.
   Continue independent work and mark the decision as outstanding.

## Waiting and handoff

[CodeRabbit](../../../.coderabbit.yaml) reviews a PR when it opens and
reviews new changes on each push, outside required checks. Look for a
completed review or explicit no-findings result for the latest push.
A walkthrough or progress comment alone is insufficient. If every path
is excluded or the bot explicitly skips review, report why.

- While CI or review is pending, finish available work, then use the host
  watcher. In T3 call `watch_pull_request` with `until: "merged"` so the
  thread stays active past green CI. End the turn with a pending update.
  The watch persists across wakes. Resume at step 3 without re-registering.
- If review fails or watching is unavailable, report the blocker and what
  remains. If the PR closes or merges early, flag outstanding follow-up.
- Hand back as ready only when the latest required checks pass, review
  finished or was skipped as above, and no confirmed defects or required
  decisions remain open. In T3 call `unwatch_pull_request` before handoff.
  Summarize CI, review and fixes. The watch mode grants no permission to
  merge.
