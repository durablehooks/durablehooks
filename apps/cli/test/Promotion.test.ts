/** A review can be shared without exposing endpoint paths or source key material. */
import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Option, Schema } from "effect";
import { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { describe, plan } from "../src/Promotion.ts";

test("promotion redacts paths and binds approval to the exact target, file, missing keys and force choice", () => {
  const preview = (
    api = "https://api.example",
    id = "env_00000000000000000000000001",
    path = "private",
    force = false,
    keys: string[] = [],
  ) =>
    plan(
      api,
      EnvironmentId.make(id),
      AppliedRouting.none,
      Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: { app: { url: "https://receiver.example/" + path } },
        connections: [{ source: "billing", destination: "app" }],
        sources: { billing: { verify: "stripe" } },
      }),
      force,
      new Set(keys),
    );
  const initial = preview();
  expect(JSON.stringify(initial) + describe(initial)).not.toContain("private");
  expect(initial.changes).toContain("+ connection billing → app");
  expect(initial.missingSecrets).toEqual(["billing"]);
  expect(describe(initial)).toContain(
    "dh secrets set billing -e env_00000000000000000000000001 --api-url https://api.example",
  );
  expect(describe(preview("http://[::1]:4401"))).toContain(
    "--api-url 'http://[::1]:4401'",
  );
  expect(describe(preview("https://api.example/private"))).not.toContain(
    "dh secrets set",
  );
  for (const other of [
    preview("https://other.example"),
    preview(undefined, "env_00000000000000000000000002"),
    preview(undefined, undefined, "other"),
    preview(undefined, undefined, undefined, true),
    preview(undefined, undefined, undefined, false, ["billing"]),
  ])
    expect(other.confirm).not.toBe(initial.confirm);
});

test("loading a config that changes the selected API cannot redirect a confirmed write", async () => {
  const dir = await mkdtemp(join(tmpdir(), "dh-promotion-"));
  const writes: string[] = [];
  const bodies: unknown[] = [];
  const receipt = {
    version: 1,
    appliedAt: "2026-12-13T12:00:00.000Z",
    definition: { destinations: {}, connections: [] },
    added: { destinations: [], connections: [] },
  };
  const serve = (name: string) =>
    Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        if (!new URL(req.url).pathname.endsWith("/routing"))
          return new Response(null, { status: 404 });
        if (req.method === "PUT") {
          writes.push(name);
          bodies.push(await req.json());
          return Response.json(receipt);
        }
        return Response.json({
          version: 0,
          appliedAt: null,
          definition: { destinations: {}, connections: [] },
        });
      },
    });
  using selected = serve("selected");
  using other = serve("other");
  const api = selected.url.origin;
  const credentials = join(dir, "credentials.json");
  const config = join(dir, "durablehooks.config.ts");
  const run = async (...args: string[]) => {
    const proc = Bun.spawn(
      [
        process.execPath,
        join(import.meta.dir, "../src/main.ts"),
        "apply",
        "--json",
        ...args,
      ],
      {
        cwd: dir,
        env: {
          PATH: process.env.PATH ?? "",
          DURABLEHOOKS_CONFIG_DIR: dir,
          DURABLEHOOKS_HOSTED_API_URL: api,
          DURABLEHOOKS_ENVIRONMENT: "env_00000000000000000000000001",
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [code, out, err] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    expect(code, err).toBe(0);
    return { out, err };
  };
  try {
    const definition = "export default {destinations:{},connections:[]};";
    await writeFile(config, definition);
    const preview = await run("--preview");
    const { confirm } = Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.Struct({ confirm: Schema.String })),
    )(preview.out);
    await writeFile(
      config,
      `import {writeFileSync} from "node:fs";writeFileSync(${JSON.stringify(credentials)},JSON.stringify({current:${JSON.stringify(other.url.origin)},sessions:{}}));` +
        definition,
    );
    const applied = await run("--confirm", confirm);
    expect(writes).toEqual(["selected"]);
    expect(JSON.parse(applied.out)).toEqual(receipt);
    // An older API decodes a bare routing definition and must refuse this write.
    expect(
      Option.isNone(Schema.decodeUnknownOption(RoutingDefinition)(bodies[0])),
    ).toBe(true);
    expect(bodies).toEqual([
      { expectedVersion: 0, definition: { destinations: {}, connections: [] } },
    ]);
    expect(applied.err).not.toContain(other.url.origin);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
