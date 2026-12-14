/** Agent clients read these files before any task can ask them to fix a broken skill. */
import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { YAML } from "bun";

const root = resolve(import.meta.dir, "../..");
const skills = resolve(root, ".claude/skills");
const names = readdirSync(skills, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

const codex = resolve(root, ".agents/skills");
test("both clients can discover the same skills", () => {
  expect(readdirSync(codex).sort()).toEqual([...names].sort());
});

for (const name of names) {
  test(`${name} has readable skill metadata`, () => {
    expect(name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(name.length).toBeLessThanOrEqual(64);
    const shared = resolve(skills, name, "SKILL.md");
    const client = resolve(codex, name, "SKILL.md");
    for (const entry of [shared, client]) {
      const header = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(
        readFileSync(entry, "utf8"),
      )?.[1];
      if (!header) throw new Error(`Missing YAML frontmatter in ${entry}`);
      const metadata = YAML.parse(header);
      // Root installs should offer only the skills in skills/.
      expect(metadata).toMatchObject({ name, metadata: { internal: "true" } });
      if (
        !metadata ||
        typeof metadata !== "object" ||
        !("description" in metadata)
      )
        throw new Error(`Missing description in ${entry}`);
      expect(metadata.description).toMatch(/\S/);
    }
    if (name === "search" || name === "harden") {
      expect(readFileSync(client, "utf8")).toContain(
        `../../../.claude/skills/${name}/SKILL.md`,
      );
      expect(
        YAML.parse(
          readFileSync(resolve(codex, name, "agents/openai.yaml"), "utf8"),
        ),
      ).toMatchObject({ policy: { allow_implicit_invocation: false } });
    } else expect(realpathSync(client)).toBe(shared);
  });
}

for (const pattern of [
  "AGENTS.md",
  "apps/*/AGENTS.md",
  "*/AGENTS.md",
  ".claude/skills/*/SKILL.md",
  ".agents/skills/*/SKILL.md",
]) {
  for (const file of new Bun.Glob(pattern).scanSync({ cwd: root, dot: true })) {
    if (file.endsWith("AGENTS.md")) {
      test(`${file} and its parent guides fit the 32 KiB instruction budget`, () => {
        let directory = dirname(resolve(root, file));
        let bytes = 0;
        while (true) {
          const guide = resolve(directory, "AGENTS.md");
          if (existsSync(guide)) bytes += readFileSync(guide).length;
          if (directory === root) break;
          directory = dirname(directory);
        }
        expect(
          bytes,
          "Move detailed guidance into a linked reference",
        ).toBeLessThanOrEqual(32 * 1024);
      });
    }
    test(`${file} links to existing local references`, () => {
      const path = resolve(root, file);
      for (const [, target] of readFileSync(path, "utf8").matchAll(
        /\]\(([^)#\s]+)(?:#[^)]*)?\)/g,
      )) {
        if (!target || target.includes("://")) continue;
        expect(existsSync(resolve(dirname(path), target)), target).toBe(true);
      }
    });
  }
}
