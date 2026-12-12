# Adapters

Implement context ports without depending on a host app. Read [storage constraints](../docs/pitfalls.md#workers-and-storage) before changing a query, transaction or retry. Exercise repository behaviour against real SQLite. Test interleaved calls in `adapters/sqlite/test` as described in the [object guide](../apps/environment/AGENTS.md).

### Change the database

1. Edit `adapters/sqlite/src/schema.ts`.
2. Run `bun run generate` in `adapters/sqlite` and commit the new migration
   folder with the schema change.
3. Restart `bun run dev`: migrations are read when the stack starts.

Migrations only add. Never edit or delete an applied migration: each
environment's database migrates itself when it is next opened, and an edited
file fails every one of them.

The two D1 databases are migrated when the stack deploys, each from its own
folder in `adapters/d1`: the control database from `src/schema.ts` with
`bun run generate` (into `migrations/`), the Usage database from
`src/usageSchema.ts` with `bun run generate:usage` (into
`usage-migrations/`). The same rule holds for both.

A migration's folder must sort after every migration a database may
already have applied: Alchemy refuses one that sorts before
(`NonLinearMigrationHistoryError`), and stops the deploy. Two branches
that each add one can merge out of order, so after merging, rename the
branch's own folders (never one already deployed) to sort after main's,
and point the first one's snapshot at main's last. Each package's
`MigrationOrder.test.ts` fails when the names stop following the
snapshots' chain; Acme's ledger (`acme/migrations`) is held to it too.
