/** Catch direct dashboard API calls with no corresponding CLI implementation.
 * Interactive browser sign-in is the handoff behind dh login. */
import { expect, test } from "bun:test";
import { join } from "node:path";

const operations = async (directory: string) => {
  const calls = new Set<string>();
  for await (const name of new Bun.Glob("**/*.ts").scan(directory)) {
    if (name.endsWith("Mcp.ts")) continue;
    const content = await Bun.file(join(directory, name)).text();
    for (const [, group, action] of content.matchAll(
      /\bapi\s*\.\s*(\w+)\s*\.\s*(\w+)\s*\(/g,
    ))
      calls.add(group + "." + action);
  }
  return calls;
};
test("dashboard operations also have CLI implementations", async () => {
  const web = await operations(join(import.meta.dir, "../../web/src/app"));
  const cli = await operations(join(import.meta.dir, "../src"));
  expect(web.has("sources.test")).toBe(true);
  web.delete("signIn.methods");
  // Closure requires a recent same-origin browser cookie and rejects bearer sessions.
  web.delete("usage.closeWorkspace");
  expect([...web].filter((operation) => !cli.has(operation)).sort()).toEqual(
    [],
  );
});
