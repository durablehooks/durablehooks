# Durablehooks licences

Copyright 2026 Kai Spencer

The Durablehooks core is open source under the [Apache License 2.0](LICENSE).
It includes the webhook engine, API, dashboard, CLI and single-workspace
deployment. You can run it for a team, use it in a commercial application,
modify it or build your own hosted service around that code under Apache-2.0.

The hosted components are source available under the
[Elastic License 2.0](LICENSE-ELASTIC). They include the operator control
plane, multi-workspace provisioning, subscription processing, commercial
plan enforcement and hosted stack wiring. ELv2 permits internal use. It
prohibits offering the covered software as a hosted or managed service
when third parties get access to a substantial set of its features or
functionality. See the full licence for the other conditions.

## Which files are covered?

[cloud.json](cloud.json) is the definitive list of ELv2 paths relative to
the repository root. A trailing slash covers every file under that directory.
All other Durablehooks files are Apache-2.0. Third-party material keeps its
own terms, including the notices in [NOTICE](NOTICE). A package marked
`Apache-2.0 AND Elastic-2.0` contains files under both licences. Each file
has one licence. The full development stack uses both.

To get the Apache sources on their own, run `bun run selfhost ../durablehooks-core`
from a Git checkout. Use a new directory and follow the [setup guide](SELFHOST.md).
The export selects the single-workspace entry points and omits the hosted
components. Switching billing off in the full checkout does not change
its licence.

This split applies to this revision and subsequent revisions carrying
these terms. It does not revoke rights already granted for earlier copies.
