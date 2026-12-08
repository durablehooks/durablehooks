---
name: harden
description: Find a mistake people and agents keep repeating in this repo and make it impossible, as one PR. Run as /harden, optionally with an area or a mistake to start from.
disable-model-invocation: true
---

# Harden

One run makes one mistake impossible and ships it as one PR. Run it again
for the next. A run that tries to do everything at once costs a great deal
and proves little.

## 1. Find the candidates

Skip this step if the person named a mistake.

Use one `Explore` subagent to read, and keep only its summary:

- `git log` on `main`: commits that fix something a commit before them did
  ("never", "again", "only", "instead"), and files fixed more than once.
- Review comments on merged PRs (`gh pr list --state merged`,
  `gh api repos/{owner}/{repo}/pulls/<n>/comments`) that say the same thing
  twice.
- AGENTS.md's "Things that will trip you up": each entry is a mistake
  someone made at least once.
- The project's memory notes on how the person wants work done.

Rank them by how often the mistake was made, how much it costs when it
ships (a tenant's data, a deploy, a security rule above a dashboard
detail), and how cheaply it can be enforced. Show the person the top five
with one line of evidence each, and take the first unless they pick another.

## 2. Make it impossible

Follow the `make-it-impossible` skill: the ladder, then proving the check
fails on the real past mistake, then deleting the prose it replaces. If
the mistake is an interleaving (claims, retries, the alarm), follow
`formal-verification` instead, and make the model replay the past bug.

## 3. Ship it

On a branch of its own, one PR: the check, the proof that it catches the
past mistake (the failing output, pasted), and the prose removed. Verify as
AGENTS.md says (`bun run verify:fast` and the files the change touches),
push, and read CI.

## Keep

Never remove a test that guards security, privacy or a promise to a tenant
to make room for a check (see `writing-tests`).

Adapted from poteto's pstack (MIT, see `../PSTACK-LICENSE`).
