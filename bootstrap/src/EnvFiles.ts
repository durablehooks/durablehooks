/**
 * Which `.env` files at the workspace root set a variable. Bun loads them
 * into the environment before any code runs, `bun run` included, so a
 * variable alone cannot say it was typed in the shell. The bootstrap reads
 * what it is given (the operators' list, a key to restore) only from the
 * shell, and stops when a file sets it: a local file left with a
 * development list would otherwise be written over the real one, and a key
 * does not belong in a file at all.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** A line that sets a variable, `export` or not, and the variable's name. */
const assignment = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;

/** The `.env` files in `root` that set a variable whose name `name` matches. */
export const filesSetting = (
  root: string,
  name: RegExp,
): ReadonlyArray<string> =>
  readdirSync(root)
    .filter((file) => file === ".env" || file.startsWith(".env."))
    .filter((file) =>
      readFileSync(join(root, file), "utf8")
        .split("\n")
        .some((line) => {
          const set = assignment.exec(line)?.[1];
          return set !== undefined && name.test(set);
        }),
    );
