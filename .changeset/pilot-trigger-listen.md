---
"durablehooks": patch
---

`dh trigger --as github --list` (or `--as` any provider, with `--json` for scripts) lists that provider's bundled test events with no source, sign-in, `dh dev` session, network or files written. A source you name still lists the events its preset offers.

GitHub's bundled events now include `workflow_run.completed`, a CI run that failed on its first attempt, and `workflow_run.completed.rerun`, the same run passing on attempt 2 with its own `X-GitHub-Delivery`. `dh scenario github ci-rerun` sends both for one run, as do two triggers with the same `--seed`. An event with no example and no project file now says which are built in and how to send it. A body given with `-d` no longer needs a project file. Locally, a GitHub event with no example sent with its body, such as `dh trigger --dev github workflow_job.completed -d @event.json` (or the MCP `trigger_event` tool with `event` and `data`), carries `X-GitHub-Event: workflow_job` and a new `X-GitHub-Delivery`, which `--repeat` and replays keep. A project fixture's file name is never taken as the event: pass `-H 'x-github-event: …'`, as `dh trigger` now says when it is missing. `-H` still wins over both headers.

Event names are now letters, digits and `. _ - / :`, checked before anything is read, sent or saved, and `-H` refuses a value with a line break or other control character. `dh trigger --as <provider>` with no source refuses a flag that sends or picks a target (`--dev`, `--hosted`, `-d`, `--repeat`), rather than ignoring it. The two GitHub CI run events now tell one history: the failed attempt ended a minute before the rerun started.

`dh listen` no longer prints destination signing secrets by default, so its output can be shared. Each destination's line names the `dh secrets reveal` command for the same environment and API. Pass `--show-secrets` to print them on stderr as before. `--json` never prints them and refuses `--show-secrets`. After a delivery that failed, `dh listen` says on stderr that nothing retries it and gives the `dh deliveries replay` command for that environment, such as `-e env_... --local`. Successful lines and `--json` output are unchanged.
