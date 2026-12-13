---
title: dh apply
description: Routing with the Durablehooks CLI.
---

## Review a change before applying it

Run these commands from a trusted project. Loading a TypeScript config runs
its code. Review the deployed URLs in the file and the target in the preview.

```bash
dh apply -e <environment-id> --preview
dh apply -e <environment-id> --confirm <code>
dh doctor -e <environment-id>
```

The preview reads the current routing without writing. It hides destination
paths and reports missing source secrets by name. Set them on the same API
with `dh secrets set <source> -e <environment-id> --from-env <variable>`.
Keep local signing keys on your machine. Preview again after setting secrets.

Both `dh apply --confirm <code> --json` and direct `dh apply --json` return
the full applied routing, including destination URLs. Keep that output out
of shared logs. Use `--preview --json` for the redacted plan.

Use the confirmation code only after reviewing the changes. Keep the same
API, environment, file and flags. A change to routing invalidates the code.
For self-hosting, update both the API and environment service before using
confirmation. An older service rejects the reviewed request. If that happens,
upgrade and preview again. Avoid retrying as a direct apply.
If removal requires `--force`, include it during preview too. An active
`dh dev` project requires confirmation for remote writes. Outside it, plain
`dh apply` writes immediately. The doctor checks access, destinations and
source verification without contacting your handlers.

## Apply directly

```bash
dh apply                     # apply durablehooks.config.ts
dh apply -c other.config.ts  # or another file
dh apply --force             # replace routing, removing what was added in the dashboard
dh routing                   # what is applied, each source's address, and how each verifies
```

`dh apply` checks the file before it sends it, a source's `verify`
included, and once it is applied warns on standard error of each source
that verifies with no secret (every webhook from it will be held, or
under report mode fail), with the command that sets one, and of each
source in report mode that has one (webhooks that fail verification are
delivered). It reads the sources for these once routing is applied; if
that read fails, it warns of nothing, so check with `dh secrets list`.

`dh apply` replaces routing whole, so it refuses a file that leaves out a
destination or connection added in the dashboard since the file was last
applied, and prints the lines to add to it. Add them and apply again, or
pass `--force` to remove them. See
[Routing](/docs/routing#when-the-config-file-is-behind) and
[Config file](/docs/config-file).
