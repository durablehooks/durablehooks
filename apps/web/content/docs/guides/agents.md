---
title: Test webhooks with Claude Code or Codex
description: Give a coding agent a local webhook task and check what it actually proved.
---

Open your project in your coding agent. Start with a test database and disable real email, payments and other external actions.

## Reproduce a failure before editing code

In [Get started](/start), choose **Open sandbox**. Run a signed subscription event, bring Billing online and replay only its delivery. Replay again and compare the delivery IDs and access grants. **Copy agent prompt** gives your agent the relevant exercise without copying your inbox URL or any webhook data.

If `dh sandbox --help` lists the command, the agent can run a fresh hosted example without signing in. Older CLIs can use `dh demo --json` locally.

```bash
dh sandbox check --json
```

Choose `duplicates`, `signature`, `recovery` or `send` in place of `check` to isolate one problem. Check the exit status and `ok`, then compare `attempts`, `held` and `grants`. These results describe the example apps. Test your own handler separately.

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
