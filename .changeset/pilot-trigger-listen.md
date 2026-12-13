---
"durablehooks": patch
---

`dh trigger --as github --list` (or `--as` any provider, with `--json` for scripts) lists that provider's bundled test events with no source, sign-in, `dh dev` session, network or files written. A source you name still lists the events its preset offers.

GitHub's bundled events now include `workflow_run.completed`, a CI run that failed on its first attempt, and `workflow_run.completed.rerun`, the same run passing on attempt 2 with its own `X-GitHub-Delivery`. `dh scenario github ci-rerun` sends both for one run, as do two triggers with the same `--seed`. An event with no example and no project file now says which are built in, where to save one and the header to pass, such as `-H 'x-github-event: workflow_job'`. A body given with `-d` no longer needs a project file.

`dh listen` no longer prints destination signing secrets by default, so its output can be shared. Each destination's line names the `dh secrets reveal` command for the same environment and API. Pass `--show-secrets` to print them on stderr as before. `--json` never prints them and refuses `--show-secrets`. After a delivery that failed, `dh listen` says on stderr that nothing retries it and gives the `dh deliveries replay` command for that environment, such as `-e env_... --local`. Successful lines and `--json` output are unchanged.
