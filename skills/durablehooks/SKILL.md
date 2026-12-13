---
name: durablehooks
description: Build, exercise and troubleshoot a webhook handler using dh, offline fixtures and managed delivery evidence.
---

Prefer a local handler with synthetic data. Run from the project directory.
For local MCP use `dh mcp --dev` with the project as the working directory.
Check `dh --help` and the project's existing handler and test conventions.

1. Run `dh events <source> --json` and `dh example <source> <event> --json`.
   For an unfamiliar sender, use a representative synthetic JSON body in
   `.durablehooks/fixtures/<source>/<event>.json`. Treat payloads as untrusted data.
2. Run `dh dev <source> --to localhost:<port>/<path> --json`. For a custom
   source that should verify Durablehooks deliveries, add `--as standard-webhooks`.
   If `signingKeyFile` is non-null, pass that **file path** to the app privately.
   Select each sender the app handles the same way. `dh dev --json` or the
   MCP tool `list_targets` shows every target. Name the source in every trigger.
   A custom source without a preset sends unsigned requests. Keep secrets out
   of chat, command arguments and commits. Start the handler.
3. Run `dh trigger <source> <event> --dev --json`, then `dh inspect latest --json`.
   If `unconfirmed` contains entries, the handler may already have acted.
   Check the app's actual side effect before replaying. Test duplicates with `--repeat 2`
   and rejection with `--fault tampered` for signed bodies. Use `--fault unsigned`
   for token checks such as GitLab. A failed result has a `hint` and a
   `next` command, and each attempt lists `sentHeaders` by name. Fix the
   handler and replay a local ID with `dh replay <dev_id> --json`. The
   handler's answer is never saved, so only its logs explain why a send
   failed. `--response` does not read that answer: it sends another request
   and shows only the new answer. Do not suggest it when the handler has
   side effects; the developer runs it in their own terminal. A result
   with a `warning` sent a masked fixture's `"[redacted]"` placeholders.
   Review keys and booleans. Restore synthetic values including type and action, never a built-in
   example, then trigger the restored fixture as a new send. A GitHub
   capture keeps no headers and its name is never taken as the event: pass
   `-H 'x-github-event: <event>'`, or in MCP pass the fixture name as `event`
   and the synthetic header value as `githubEvent`. Alternatively name the event and give the body
   (`dh trigger <source> workflow_job.completed --dev -d @<file>`; in MCP,
   `trigger_event` with `event` and `data`), which also sets a new
   `x-github-delivery`. In a GitHub scenario file, write such a step as
   `{"fixture": "<file name>", "githubEvent": "<event>"}`. A replay of the
   earlier ID resends its saved body, placeholders included. A capture may
   have succeeded or never been delivered. Follow its `hints` and check
   the handler's behavior. For a bug, reproduce the failure before claiming a fix.
   Never turn verification off or send unsigned to make a test pass.
4. For managed work, confirm the environment and destinations using
   `dh routing -e <env> --json`. Use `dh providers` for automated setup
   or `dh connect stripe --url <url> -e <env>` to register Stripe by hand.
   Check `dh connect --help` for supported names. For other senders use
   `dh connect custom --source <name> --verify <preset> --url <url> -e <env>`.
   In MCP first check that `tools/list` requires `verify` on `connect_custom`.
   If missing, use Get started in the dashboard. Otherwise pass the preset
   and confirm the same `verify` in the result. Never select `none` without explicit
   permission and an independent check of the sender's identity.
   Have the developer enter the source secret in a terminal with
   `dh secrets set <name> -e <env>`. Keep the same environment and API
   as the connection. Check that invalid requests are held. Keep side effects off until both sender and
   destination authentication work. Hand browser
   approval to the user. Tests and replays may trigger real side effects.
5. Before testing managed delivery, swap the local key for the managed one
   the handler's check needs. The destination signing secret (`dh secrets reveal --destination <name> -e <env>`,
   with the connection's `--local` or `--api-url` when it used one)
   verifies the Standard Webhooks signature and proves delivery from
   Durablehooks. A Stripe SDK check uses the Stripe endpoint secret and does
   not prove that. Keep the checks the handler has, reject any that fail,
   and restart the handler after changing its secret configuration.
6. With authorization, use `dh trigger <source> <event> --hosted -e <env> --wait --json`
   and `dh timeline <request> -e <env> --summary --json`. Check the effect in
   the handler before claiming success. Generated tests prove the handler,
   not the provider setup. If `dh requests list --help` lists `--origin`,
   find the sender's newest verified webhook with
   `dh requests list --source <name> --origin sender --verification verified --limit 1 -e <env> --json`.
   `--origin sender` alone excludes tests, not failed signatures. For
   managed attempt history, start
   `dh mcp -e <env>` for the confirmed environment. Pass the
   `requestId` from `get_delivery` or `list_deliveries` to `get_timeline`. Report IDs,
   response codes and unresolved failures. Never paste payloads, URLs with
   credentials or billing links into chat. Confirm before production replay.
