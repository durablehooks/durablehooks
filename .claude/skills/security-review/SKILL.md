---
name: security-review
description: >-
  Review changes to Durablehooks authorization, operator access, secret handling, destinations or sensitive output for regressions.
metadata:
  internal: "true"
---

# Review a data boundary

Use [who may do what](../../../docs/authorization.md) and the affected
contract. Work from code and local tests with synthetic data. Keep reviews
read-only unless implementation was requested.

- Trace the caller from middleware to the resource lookup and response.
  Compare the owning session, an API key with limited scope, another
  workspace and an operator where applicable. Check group placement in
  `Api.ts` and narrowing in `OperatorView.ts`. Compare a stranger's answer
  with the answer for an absent resource.
- Follow sensitive fields through errors, response headers, logs, queue
  payloads, notices, analytics, UI history and devtools. Check redaction at
  each handoff, including failed reads and secret reveals with `no-store`.
- For outbound URLs check both configuration and dispatch, including
  previously stored routing and alert webhooks. Use the local public-policy
  lane for the deployment rule.
- Pair each refusal with an allowed case. Use [the test map](../../../docs/verification.md)
  to locate coverage such as hosted, admin-tenants, signatures, destinations
  or alerts. Preserve every existing privacy assertion.

Report each finding with the affected actor, data, source location, evidence
and smallest meaningful regression test. Distinguish missing coverage from
an observed violation. Omit sensitive values from the report.
