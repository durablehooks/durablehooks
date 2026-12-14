---
title: Test webhooks with Claude Code or Codex
description: Give a coding agent a local webhook task and check what it actually proved.
---

Open your project in your coding agent. Start with a test database and disable real email, payments and other external actions.

## Start with a webhook example

Choose an event in the [payload generator](/tools/payload-generator) or try a failure in the [signature verifier](/tools/signature-verifier). Select **Read the prompt** to review the local test, then **Copy agent prompt** and paste it into Claude Code or Codex in your project.

The agent generates a fresh example from the selected event. An expired Stripe timestamp uses `--fault stale` and a changed body uses `--fault tampered`. The prompt also asks the agent to send the valid event twice with `--repeat 2` and check for duplicate side effects. Edits, files and signing secrets stay out of the prompt.

The [request inspector](/tools#request-inspector) offers a general task. It never copies your inbox URL or captured requests into the prompt.

## Give the agent a task

```text [Agent prompt]
Find the provider and webhook route in this project. Ask if either is ambiguous. Follow https://durablehooks.com/docs/local-development.md and use dh dev with a loopback URL. Load signingKeyFile privately. Use dh trigger with --dev for every test. For a signed provider, test a valid event, a tampered body and a duplicate. Use synthetic records only. Never print keys, use hosted credentials or contact customers. Report HTTP statuses, business changes and the commands I can repeat.
```

## Review the evidence

| Test         | What to look for                      |
| ------------ | ------------------------------------- |
| Valid event  | 2xx and the intended database change  |
| Changed body | A signature error and no change       |
| Duplicate    | Two successes and one business action |

A failing duplicate test usually needs a [stable operation key](/docs/guides/duplicates). If both signatures fail, start with the [provider guide](/docs/guides).

The agent can also use `dh mcp --dev` after local setup. A passing local test leaves one last step. [Send a real sandbox event](/docs/quickstart) to check registration and the provider’s key.
