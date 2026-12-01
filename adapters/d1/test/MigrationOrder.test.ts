/**
 * The migrations are applied in the order of their folders' names, and
 * Alchemy refuses one that sorts before a migration already applied
 * (`NonLinearMigrationHistoryError`). Two branches that each add a
 * migration can merge into an order that a database migrated from one of
 * them refuses: Acme's `told` sorted before `signatures`, which prod had
 * applied, and its deploy stopped. Drizzle's snapshots record the order
 * the migrations were made in (each names the one before it), so the
 * names must follow that chain: a merge that breaks it is caught here, and
 * is put right by renaming the newer branch's folders to sort after.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const Folders: ReadonlyArray<string> = ["migrations", "usage-migrations"];

describe("the migrations' order", () => {
  for (const folder of Folders) {
    test(`${folder}: each folder's snapshot follows the one sorted before it`, () => {
      const root = join(import.meta.dir, "..", folder);
      const names = readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
      let previous: string | undefined;
      for (const name of names) {
        const snapshot = JSON.parse(
          readFileSync(join(root, name, "snapshot.json"), "utf8"),
        ) as { readonly id: string; readonly prevIds: ReadonlyArray<string> };
        if (previous !== undefined) {
          expect({
            name,
            follows: snapshot.prevIds.includes(previous),
          }).toEqual({
            name,
            follows: true,
          });
        }
        previous = snapshot.id;
      }
    });
  }
});
