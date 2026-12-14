---
name: ship
description: >-
  Use when asked to open, push or finish a Durablehooks PR. Covers changesets, one independent review before push, verification and CI follow-up.
metadata:
  internal: "true"
---

# Ship a pull request

Confirm the base, branch, scope and existing PR. Keep unrelated edits out
of the commit. For a user-visible dh change include a patch changeset per
[Releases](../../../CONTRIBUTING.md#releases). Release approval, deployment
and merging require their own authorization.

## Before the first push

Stage the intended files, including new files. Use the merge base with
the target branch (the parent for a stack). Check that
`git diff --cached <merge-base>` shows the complete proposed PR, including
any earlier local commits.

1. Spawn **one read-only review subagent with a fresh context**. In Codex
   use `spawn_agent` with `fork_turns: "none"`. Give it the user's goal,
   constraints, merge-base SHA and diff command, without the conversation
   or your implementation rationale. Ask it to read the relevant guides
   and surrounding code. Include the following in the brief.

   > Review the proposed diff for concrete regressions, missed requirements
   > and risks to delivery, tenant isolation or privacy. Give a file and
   > line, a triggering scenario and the impact for each finding, or say
   > you found none. Skip optional polish. Review only. Leave edits, tests,
   > delegation and PR actions to the parent.

2. Run [verify-change](../verify-change/SKILL.md) in the parent while the
   reviewer reads the diff. Keep the candidate stable until both finish.
   If independent review is unavailable, review the diff yourself and
   disclose the fallback.
3. Check findings against the code. Batch confirmed, in-scope fixes,
   inspect the revised diff and repeat affected checks before pushing.
   Ask the user about consequential choices with a recommendation.
   The parent owns follow-up. Fixes, CI retries and watcher wakes do
   not start another review.

## Push and follow through

Verify any later changes with [verify-change](../verify-change/SKILL.md).
Commit and push the intended branch. Create or update one PR against the
requested base using the host's PR tools. Explain why the change is needed,
summarize review and verification, and note gaps without private data.

Stay responsible for [CI](../../../docs/verification.md) in this thread.
On opening or taking over a PR and on each wake, read the reviews, inline
threads and PR comments. Check findings against the current code, address
confirmed defects and check the required aggregate on the latest head.
For failures, read the job log and artifacts, reproduce the affected file
and follow [bug-fix](../bug-fix/SKILL.md). Recheck CI after each push.

[Automatic CodeRabbit reviews](../../../.coderabbit.yaml) are paused.
Only request or wait for a CodeRabbit review if the user asks.

- While checks or a requested review are pending, finish available work,
  then use the host watcher. In T3 call `watch_pull_request` once and end
  the turn with a pending update. Use `until: "checks"` for ordinary PRs
  and `until: "merged"` to stay active past green CI for a requested review
  or authorized merge. Resume follow-up on wake.
- If watching is unavailable, report what remains. If the PR closes or
  merges early, flag outstanding follow-up.
- Hand back as ready when the latest required checks pass, any requested
  review is complete and no confirmed defects or required decisions remain
  open. In T3 call `unwatch_pull_request` before handoff if watching.
  Summarize CI, review and fixes.
