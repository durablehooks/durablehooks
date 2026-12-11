/**
 * The environment object's code runs in Bun: `EnvironmentCore.ts` loads
 * here, with no workerd, and neither it nor any module of this app it
 * reaches imports Alchemy at run time. Alchemy's Cloudflare packages are
 * the Cloudflare side's alone (`EnvironmentLive.ts`), so a test can build
 * the object on stand-ins for its ports; one runtime import of them in the
 * core, or in a module the core imports, would tie it to workerd again.
 *
 * A type-only import is erased, and allowed: the modules are read as Bun
 * transpiles them (`scanImports`), which leaves those out.
 */
import { describe, expect, test } from "bun:test";
import { dirname, join, relative } from "node:path";
import * as EnvironmentCore from "../src/EnvironmentCore.ts";

const src = join(import.meta.dir, "..", "src");
const transpiler = new Bun.Transpiler({ loader: "ts" });

/** Whether an import names Alchemy, which only the Cloudflare side may. */
const isAlchemy = (path: string) =>
  path === "alchemy" ||
  path.startsWith("alchemy/") ||
  path.startsWith("@alchemy.run/");

/**
 * Every module of this app `entry` reaches through its runtime imports,
 * with what each imports at run time, `entry` first.
 */
const reached = async (entry: string) => {
  const modules = new Map<string, ReadonlyArray<string>>();
  const pending = [entry];
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (modules.has(file)) {
      continue;
    }
    const imports = transpiler
      .scanImports(await Bun.file(file).text())
      .map((found) => found.path);
    modules.set(file, imports);
    for (const path of imports) {
      if (path.startsWith(".")) {
        pending.push(join(dirname(file), path));
      }
    }
  }
  return modules;
};

describe("EnvironmentCore", () => {
  test("loads in Bun", () => {
    expect(EnvironmentCore.make).toBeFunction();
  });

  test("imports nothing of Alchemy at run time, nor does any module of this app it reaches", async () => {
    const modules = await reached(join(src, "EnvironmentCore.ts"));
    // The core reaches the relay, the watchers and the alarm, at least.
    expect([...modules.keys()].map((file) => relative(src, file))).toEqual(
      expect.arrayContaining([
        "EnvironmentCore.ts",
        "Alarm.ts",
        "RelaySockets.ts",
        "WatcherSockets.ts",
        "EnvironmentRpc.ts",
      ]),
    );
    const offending = [...modules].flatMap(([file, imports]) =>
      imports
        .filter(isAlchemy)
        .map((path) => `${relative(src, file)} imports ${path}`),
    );
    expect(offending).toEqual([]);
  });
});
