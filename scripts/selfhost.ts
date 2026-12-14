/** Export the Apache sources into a fresh directory. Resolve the edition
 * before bundling so a missing dependency cannot fall back to cloud code. */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import cloud from "../cloud.json" with { type: "json" };

const excluded = (path: string) =>
  cloud.some((entry) =>
    entry.endsWith("/") ? path.startsWith(entry) : path === entry,
  );
// Include local TypeScript modules during development, never ignored files
// or arbitrary untracked data from the worktree.
export async function exportSources(root: string) {
  const tracked = await Bun.$`git ls-files -z`.text();
  const added =
    await Bun.$`git ls-files --others --exclude-standard -z -- '*/src/*.ts' Stack.ts selfhost.run.ts SELFHOST.md skills/test-webhooks/`.text();
  const sources = (tracked + added).split("\0").filter(Boolean);
  const removed = new Set([
    ...cloud
      .filter((path) => /^(apps|adapters|contexts)\/[^/]+\/$/.test(path))
      .map((path) => path.slice(0, -1)),
    "bootstrap",
    "e2e",
    "acme",
    "dogfood",
  ]);
  const packages = new Set(
    [...removed].map(
      (dir) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).name,
    ),
  );
  mkdirSync(root);
  for (const path of sources) {
    if (excluded(path) || path.includes("/test/")) continue;
    if (
      !/^(apps|packages|contexts|adapters|patches)\//.test(path) &&
      ![
        "LICENSE",
        "NOTICE",
        "SELFHOST.md",
        "skills/durablehooks/SKILL.md",
        "skills/test-webhooks/SKILL.md",
        "skills/test-webhooks/references/providers.md",
        "skills/test-webhooks/agents/openai.yaml",
        "skills/test-webhooks/scripts/github-pr.jsonl",
        "package.json",
        "bun.lock",
        "bunfig.toml",
        "tsconfig.json",
        "tsconfig.base.json",
        "tsconfig.stack.json",
        "Stack.ts",
        "selfhost.run.ts",
        "durablehooks.config.ts",
        ".gitignore",
      ].includes(path)
    )
      continue;
    // Refuse to overwrite a module if a hosted path falls out of the map.
    const target = join(
      root,
      path
        .replace(/\/SelfHosted\.ts$/, "/Edition.ts")
        .replace(/^selfhost\.run\.ts$/, "alchemy.run.ts")
        .replace(/^SELFHOST.md$/, "README.md"),
    );
    if (existsSync(target)) throw new Error(`Duplicate export path: ${target}`);
    mkdirSync(dirname(target), { recursive: true });
    if (path.endsWith("package.json")) {
      const manifest = JSON.parse(readFileSync(path, "utf8"));
      manifest.license = "Apache-2.0";
      for (const name of packages) {
        delete manifest.dependencies?.[name];
        delete manifest.devDependencies?.[name];
      }
      if (path === "package.json") {
        manifest.workspaces.packages = manifest.workspaces.packages.filter(
          (item: string) => !removed.has(item),
        );
        const { dev, build } = manifest.scripts;
        manifest.scripts = { dev, build };
      }
      writeFileSync(target, JSON.stringify(manifest, null, 2) + "\n");
    } else if (path === "tsconfig.json") {
      const config = JSON.parse(readFileSync(path, "utf8"));
      config.references = config.references.filter(
        (ref: { path: string }) => !removed.has(ref.path),
      );
      writeFileSync(target, JSON.stringify(config, null, 2) + "\n");
    } else if (path === "bunfig.toml") {
      writeFileSync(
        target,
        readFileSync(path, "utf8").split("[lint]")[0] ?? "",
      );
    } else copyFileSync(path, target);
  }
}
if (import.meta.main) {
  const destination = process.argv[2];
  if (!destination) throw new Error("Usage: bun run selfhost <new directory>");
  const root = resolve(destination);
  await exportSources(root);
  await Bun.$`bun install --lockfile-only --ignore-scripts`.cwd(root);
}
