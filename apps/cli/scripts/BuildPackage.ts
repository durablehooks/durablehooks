/**
 * Builds `dh` as the package npm would publish, `durablehooks`, into a
 * directory ready for `npm publish` (`apps/cli/dist-npm/`, gitignored):
 *
 * - `dh.js`: the whole CLI bundled for Node 22.18 or later, one file with
 *   `#!/usr/bin/env node`, installed as both `dh` and `durablehooks`.
 * - `config.js` and `config.d.ts`: `durablehooks/config`, which a person's
 *   `durablehooks.config.ts` imports. JavaScript, since Node refuses to
 *   strip a `.ts` file's types inside `node_modules`.
 * - `package.json`, `README.md` (`npm/README.md`, written for a user of the
 *   hosted service) and `LICENSE`, the repository's own.
 *
 * Everything is bundled, and the package has no dependencies. The
 * workspace's packages are not published, so they must be. Effect and its
 * Node platform could be dependencies, but bundled the CLI runs on exactly
 * the versions its tests ran on, never on a newer patch npm chose, and
 * installing it fetches nothing but the package: no supply chain beyond
 * this file, and an install that works offline (`test/Package.test.ts`
 * installs it that way). Bun's platform is bundled too, unused on Node, so
 * `bunx durablehooks` runs on Bun's own services (`main.ts`).
 *
 * `config.d.ts` is Bun's declarations for `src/config.ts`, with one type
 * written out: `VerifyConfig` is the registry's (`Presets.Verify`), which
 * the package cannot import, so its encoded type is printed from the
 * Schema itself with Effect's code generator, and a new preset still needs
 * no change here.
 *
 * The version is `apps/cli/package.json`'s, written into the bundle
 * (`Version.ts`). Run it with `bun run build:dh`. It runs in Bun and is
 * never part of what it builds.
 */
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Verify } from "@durablehooks/signatures/domain/Presets";
import { Codegen, Schema, SchemaRepresentation } from "effect";

const root = new URL("..", import.meta.url).pathname;
const repository = new URL("../../..", import.meta.url).pathname;

/** Where `bun run build:dh` writes the package. */
export const defaultDirectory = join(root, "dist-npm");

/** The oldest Node that strips a `.ts` config file's types without a flag. */
export const nodeEngine = ">=22.18";

/** Drops every check from a representation: a type has none. */
const unchecked = <A>(value: A): A =>
  Array.isArray(value)
    ? (value.map(unchecked) as A)
    : value !== null &&
        typeof value === "object" &&
        Object.getPrototypeOf(value) === Object.prototype
      ? (Object.fromEntries(
          Object.entries(value).map(([key, inner]) => [
            key,
            key === "checks" ? [] : unchecked(inner),
          ]),
        ) as A)
      : value;

/** `VerifyConfig` written out, from the registry's Schema. */
export const verifyConfigType = (): string => {
  const document = SchemaRepresentation.toRepresentation(
    Schema.toEncoded(Verify).ast,
  );
  const module = new Codegen.Module();
  module.addSchemas(
    { VerifyConfig: unchecked(document.representation) },
    { references: unchecked(document.references), typeOnly: true },
  );
  return module.print().trim();
};

const presetsImport =
  'import type * as Presets from "@durablehooks/signatures/domain/Presets";\n';
const verifyAlias =
  'export type VerifyConfig = (typeof Presets.Verify)["Encoded"];';

/** Bun's declarations for `config.ts`, with nothing of the workspace left. */
const configDeclarations = (declared: string): string => {
  if (!declared.includes(presetsImport) || !declared.includes(verifyAlias)) {
    throw new Error(
      "config.d.ts no longer imports Presets.Verify as BuildPackage.ts expects: update it.",
    );
  }
  const written = declared
    .replace(presetsImport, "")
    .replace(verifyAlias, verifyConfigType());
  if (written.includes("@durablehooks/")) {
    throw new Error("config.d.ts still names a workspace package.");
  }
  return written;
};

const built = async (output: Promise<Bun.BuildOutput>) => {
  const result = await output;
  if (!result.success) {
    throw new AggregateError(result.logs, "The build failed.");
  }
  return result;
};

/** Builds the package into `directory`, emptied first. Gives its version. */
export const buildPackage = async (
  directory: string = defaultDirectory,
): Promise<{ readonly version: string }> => {
  const own = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  ) as {
    readonly version: string;
    readonly description: string;
    readonly license: string;
  };
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory, { recursive: true });
  const scratch = join(directory, ".build");

  await built(
    Bun.build({
      entrypoints: [join(root, "src/main.ts")],
      target: "node",
      format: "esm",
      outdir: scratch,
      naming: "dh.js",
      minify: true,
      define: { DH_VERSION: JSON.stringify(own.version) },
    }),
  );
  const cli = (await readFile(join(scratch, "dh.js"), "utf8")).replace(
    /^#!.*\n/,
    "",
  );
  await writeFile(join(directory, "dh.js"), `#!/usr/bin/env node\n${cli}`, {
    mode: 0o755,
  });

  await built(
    Bun.build({
      entrypoints: [join(root, "src/config.ts")],
      target: "node",
      format: "esm",
      outdir: scratch,
      naming: "config.js",
      dts: true,
    } as Parameters<typeof Bun.build>[0]),
  );
  await copyFile(join(scratch, "config.js"), join(directory, "config.js"));
  await writeFile(
    join(directory, "config.d.ts"),
    configDeclarations(await readFile(join(scratch, "config.d.ts"), "utf8")),
  );
  await rm(scratch, { recursive: true, force: true });

  await copyFile(join(root, "npm/README.md"), join(directory, "README.md"));
  await copyFile(join(repository, "LICENSE"), join(directory, "LICENSE"));
  const manifest = {
    name: "durablehooks",
    version: own.version,
    description: own.description,
    license: own.license,
    homepage: "https://durablehooks.com/docs/cli",
    keywords: ["webhooks", "cli", "durablehooks"],
    type: "module",
    bin: { dh: "./dh.js", durablehooks: "./dh.js" },
    exports: {
      "./config": { types: "./config.d.ts", default: "./config.js" },
      "./package.json": "./package.json",
    },
    files: ["dh.js", "config.js", "config.d.ts", "README.md", "LICENSE"],
    engines: { node: nodeEngine },
  };
  await writeFile(
    join(directory, "package.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  return { version: own.version };
};

if (import.meta.main) {
  const directory = process.argv[2] ?? defaultDirectory;
  const { version } = await buildPackage(directory);
  console.log(`durablehooks ${version} → ${directory}`);
}
