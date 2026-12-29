/**
 * Changes a row of a stage's local control database, in the file the
 * simulator keeps it in: for a state no API makes, such as a code whose
 * time has passed.
 *
 * The stack is running and writes to the same file, so SQLite is told to
 * wait for its turn. Any failure but "this is the other database" is
 * thrown: swallowed, a locked database reads as a statement that matched
 * nothing, and a cleanup that never ran fails the tests after it.
 */
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import * as StageFiles from "./StageFiles.ts";

/** Long enough for any write of the stack's, and within a test's budget. */
const patience = 2000;

/**
 * Runs `statement` on whichever of these files has its tables, and gives
 * how many rows it changed. It throws if that is none.
 */
export const changeIn = (
  files: ReadonlyArray<string>,
  statement: string,
  values: ReadonlyArray<string | number> = [],
  waitMillis = patience,
): number => {
  let changed = 0;
  for (const file of files) {
    const db = new Database(file);
    try {
      db.run(`pragma busy_timeout = ${waitMillis}`);
      changed += db.run(statement, [...values]).changes;
    } catch (error) {
      // A stage has two databases, and the ledger has none of these tables.
      if (!String(error).includes("no such table")) throw error;
    } finally {
      db.close();
    }
  }
  if (changed === 0) {
    throw new Error(`Nothing in the control database matched: ${statement}`);
  }
  return changed;
};

/** `changeIn` the databases of this stage. */
export const change = (
  stage: string,
  statement: string,
  ...values: ReadonlyArray<string | number>
): number => {
  const object = "cloudflare-runtime-D1DatabaseObject";
  const files = [...StageFiles.remember(stage, StageFiles.noNames()).databases]
    .map((id) =>
      join(
        StageFiles.alchemy,
        "local",
        "d1",
        object,
        `${StageFiles.durableObjectFile(object, id)}.sqlite`,
      ),
    )
    .filter((file) => existsSync(file));
  return changeIn(files, statement, values);
};
