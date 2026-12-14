---
title: Test webhooks with Claude Code or Codex
description: Test a Stripe webhook handler locally with signed events, reject a tampered body and verify that duplicate deliveries cause exactly one business action.
---

## Install the skill

Open your project in a terminal. The [test-webhooks skill](https://github.com/durablehooks/durablehooks/tree/main/skills/test-webhooks) works with Codex, Claude Code and other agents that support Agent Skills. You can run the tests without a Durablehooks account, a Stripe key or a public URL.

With Node.js 22.18 or later, install the CLI if you don't already have it. Choose your agent when the skills installer asks.

```bash
npm install -g durablehooks
npx skills add durablehooks/durablehooks/skills/test-webhooks
```

The path selects just this skill. To skip the third-party installer and its install statistics, copy the entire `skills/test-webhooks` directory from the repository or a CLI package that includes it into `.agents/skills/` for Codex or `.claude/skills/` for Claude Code. Reopen the project in your agent.

## Start with a webhook example

Choose an event in the [payload generator](/tools/payload-generator) or try a failure in the [signature verifier](/tools/signature-verifier). Select **Read the prompt** to review the local test, then **Copy agent prompt** and paste it into Claude Code or Codex in your project.

The agent generates a fresh example from the selected event. An expired Stripe timestamp uses `--fault stale` and a changed body uses `--fault tampered`. The prompt also asks the agent to send the valid event twice with `--repeat 2` and check for duplicate side effects. Edits, files and signing secrets stay out of the prompt.

The [request inspector](/tools#request-inspector) offers a general task. It never copies your inbox URL or captured requests into the prompt.

## Give the agent a task

Start with a test database. Disable real email, payments and other external actions, including queued work.

```text [Agent prompt]
Test my Stripe webhook handler and make sure it handles duplicates. Use test-webhooks with synthetic events on localhost. Show the HTTP statuses and how many times my application applied the credit. If you can't check the credit, say so.
```

Substitute the event and action your handler supports. Without the skill, follow [Local development](/docs/local-development#with-a-coding-agent). The CLI tests can run offline after installation. Set `DURABLEHOOKS_NO_UPDATE_CHECK=1` to skip the CLI's npm update check. Your coding agent may still send context to its own service.

## Review the evidence

| Test         | What to look for                                                       |
| ------------ | ---------------------------------------------------------------------- |
| Valid event  | 2xx and the intended database change                                   |
| Duplicate    | Two successful responses for one event and exactly one business action |
| Changed body | A signature error before duplicate handling and no further change      |

For example, a test worker should record one invoice credit after processing both deliveries. Two 200 responses alone leave duplicate handling unverified. A 400 alone can't tell you whether the signature check rejected the request. Ask for the test assertion that proves it.

A failing duplicate test usually needs a [stable operation key](/docs/guides/duplicates). If both signatures fail, start with the [provider guide](/docs/guides).

## Optional local MCP server

The skill can use the CLI directly. To give an agent tools instead, select your loopback handler with [dh dev](/docs/cli/dev) first. Start your test app with its development key and run **one** of these commands from the same project.

```bash [Claude Code]
claude mcp add --scope local --transport stdio durablehooks-local -- dh mcp --dev
```

```bash [Codex]
codex mcp add durablehooks-local -- dh mcp --dev
```

Claude Code saves this privately for this project. The Codex command registers the server globally. Check the project and handler with `list_targets` before each run. If the server lists `test_webhook`, ask it to test `invoice.paid` on source `stripe`. Older versions can use the CLI sequence in the skill.

## Investigate real deliveries later

A local test cannot check provider registration. [Send a sandbox event](/docs/quickstart) to check that separately. If you already receive webhooks in Durablehooks, you can opt into [hosted MCP](/docs/cli/providers#hosted-mcp) and grant read-only access to one environment. It reads managed delivery summaries. Keep development keys, fixtures and local history on your machine.

## Inspect a temporary inbox

For an account-free receiving test, have your agent run `dh init receive --json`,
send a synthetic POST to the returned URL and inspect `dh inbox --guest --json`.
Ask for a summary without private URLs or bodies. To inspect that inbox yourself,
run [dh inbox --pair](/docs/cli/inbox) interactively. Never ask the agent to
share a pairing code.
