/**
 * Every on/off flag of `dh` can be left off.
 *
 * Effect's `Flag.Boolean` is required until it is given a default: one
 * declared without, and the command fails with "Missing required flag"
 * for everyone who does not pass it. `dh apply` shipped `--force` that
 * way, and only the journeys, which run `dh apply` as a person does,
 * said so. This reads the declarations, so the mistake fails here, in
 * seconds.
 */
import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { join } from "node:path";

const source = join(import.meta.dir, "..", "src");

/** Each on/off flag declared under `src`, with the text of its own pipe. */
const booleanFlags = async () => {
  const found: Array<{ file: string; name: string; declared: string }> = [];
  for await (const file of new Glob("**/*.ts").scan(source)) {
    const text = await Bun.file(join(source, file)).text();
    for (const match of text.matchAll(/Flag\.Boolean\("([^"]+)"\)/g)) {
      const rest = text.slice(match.index + match[0].length);
      // Up to the next flag of the same command, or the end of its flags.
      const end = rest.search(/\n\s*\w+: Flag\.|\n\s*},/);
      found.push({
        file,
        name: match[1] ?? "",
        declared: end === -1 ? rest : rest.slice(0, end),
      });
    }
  }
  return found;
};

describe("dh's on/off flags", () => {
  test("each has a default, so a command runs without it", async () => {
    const flags = await booleanFlags();
    // The reading itself finds them: `--local` and `--json` are every command's.
    expect(flags.map((flag) => flag.name)).toEqual(
      expect.arrayContaining(["local", "json", "force"]),
    );
    expect(
      flags
        .filter((flag) => !flag.declared.includes("Flag.withDefault("))
        .map((flag) => `${flag.file}: --${flag.name}`),
    ).toEqual([]);
  });
});
