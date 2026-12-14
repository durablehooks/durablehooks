---
title: dh dev
description: Development and delivery results with the Durablehooks CLI.
---

Follow [Local development](/docs/local-development) for `dh dev`,
`events`, `example`, `trigger`, `scenario`, `inspect`, `replay`,
`fixtures save` and `fixtures capture`. These use a project directory for local simulation.
Run `dh mcp --dev` in the same directory for the local MCP tools.
Select a handler with `dh dev` first. Agents can list the selected handlers
with `list_targets`, list events, read examples, trigger, run scenarios,
inspect and replay. A local tool cannot add or change a handler, and never
returns a key, a header value or the handler's response body. CLI 0.0.3
has no `list_targets`.

To [test a handler with a coding agent](/docs/guides/agents), check
`tools/list` for `test_webhook`. Supply a source and a built-in event, such
as `stripe` and `invoice.paid`. It sends one signed event twice, then a
copy with a newline added after signing. It stops on a failed signed
attempt. Check `signed.attempts` for two 2xx responses and
`tampered.attempts` for 400, 401 or 403. A null `tampered` means skipped.
The tool reports `applicationEffects` as `unverified`. Check why the
handler rejected the changed body and count the actual business actions
in your test application. Only run this against an isolated test app.

`dh fixtures capture <request-id>` reads an existing managed request, so
it needs a session or API key for that request's environment, and the
request must still be kept. It masks the body on this machine, then writes
the fixture. Review the JSON keys and replace masked strings and zeroes with
synthetic values. Run `dh doctor --dev` to check the local signing setup, then
`dh fixtures test <source> <name>` to exercise that file against the selected
loopback handler. It refuses remaining `[redacted]` strings and exits nonzero
on rejection. Check the expected side effect in your app too.

`--response` on `dh trigger --dev` or `dh replay` comes with a new send,
so your handler runs its side effects again. The answer is not stored and
cannot be read later. The CLI hides the header values it sent and the
development key as raw text, JSON-escaped and URL-encoded. Other
encodings, such as base64, and anything else your handler returns can
still show. In the terminal, a failure's `Sent headers` line names the
headers the CLI set for the last attempt only. It does not prove they
reached the handler.

CLI 0.0.3 keeps one local target. It reads a session with several as
invalid, and `dh dev <source>` there keeps only that source. Keys and
history stay.
