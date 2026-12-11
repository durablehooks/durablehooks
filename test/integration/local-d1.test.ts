/**
 * The local D1 simulator, as every local stack runs it: two Workers, each in
 * a workerd process of its own, bind one database and use it at once, as the
 * API and admin Workers share the control database.
 *
 * Each process hosts the simulator over the same SQLite file, and workerd
 * opens it with no busy handler, so a statement that met the other
 * process's lock failed at once with `SQLITE_BUSY` (or, for the bookmark
 * taken after it, "internal error"): sign-in answered 503 now and then in
 * the hosted end-to-end journeys. Deployed, D1 is one database and never
 * says that. The simulator is patched to wait for the lock
 * (`patches/@alchemy.run%2Fcloudflare-runtime@*.patch`); a new Alchemy
 * whose runtime the patch no longer names fails here.
 *
 * It starts the runtime as Alchemy's local provider does
 * (`layerRuntime`, `LocalRuntime.ts` in `@alchemy.run/cloudflare`), not the
 * stack: what it checks is the simulator's.
 */
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { local as localD1 } from "@alchemy.run/cloudflare-runtime/core/bindings/d1/D1";
import { Runtime } from "@alchemy.run/cloudflare-runtime/core/Runtime";
import { layerRuntime } from "@alchemy.run/cloudflare-runtime/core/RuntimeServices";
import { BunServices } from "@effect/platform-bun";
import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";

/** Runs one statement on its binding and answers whether it failed, and why. */
const script = `
export default {
  async fetch(request, env) {
    const { sql, params } = await request.json();
    try {
      await env.DB.prepare(sql).bind(...params).run();
      return Response.json({ ok: true });
    } catch (e) {
      return Response.json({ ok: false, message: String(e?.message ?? e) });
    }
  },
};`;

interface Answer {
  readonly ok: boolean;
  readonly message?: string;
}

/**
 * `layerRuntime`'s type asks for Cloudflare's credentials, for a remote
 * binding's preview; only a remote binding reads them, and none is bound
 * here. The runtime does not export a layer without them.
 */
const withoutCredentials = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E> => effect as Effect.Effect<A, E>;

// Unpatched, every run of 600 had about a hundred fail; 200 sometimes had none.
const statements = 600;

test("two Workers in two processes write and read one D1 database at once, and none fails", async () => {
  const storage = mkdtempSync(join(tmpdir(), "durablehooks-local-d1-"));
  const suffix = crypto.randomUUID().slice(0, 8);
  const start = (name: string) =>
    Effect.gen(function* () {
      const runtime = yield* Runtime;
      return yield* runtime.start({
        name: `${name}-${suffix}`,
        compatibilityDate: "2026-03-10",
        compatibilityFlags: [],
        modules: [{ name: "main.js", type: "ESModule", content: script }],
        bindings: [localD1({ binding: "DB", id: "control" })],
      });
    });
  const run = (url: URL, sql: string, params: ReadonlyArray<string>) =>
    Effect.promise(() =>
      fetch(url, {
        method: "POST",
        body: JSON.stringify({ sql, params }),
      }).then((response) => response.json() as Promise<Answer>),
    );

  const program = Effect.gen(function* () {
    const api = yield* start("local-d1-api");
    const admin = yield* start("local-d1-admin");
    const created = yield* run(
      api,
      "CREATE TABLE IF NOT EXISTS rows (id INTEGER PRIMARY KEY, value TEXT)",
      [],
    );
    expect(created).toEqual({ ok: true });
    // Half writes, half reads, alternating between the two processes: a
    // read takes the lock too, for its bookmark.
    return yield* Effect.all(
      Array.from({ length: statements }, (_, i) =>
        run(
          i % 2 === 0 ? api : admin,
          i % 4 < 2
            ? "INSERT INTO rows (value) VALUES (?)"
            : "SELECT count(*) FROM rows WHERE value = ?",
          [`value-${i}`],
        ),
      ),
      // Keep both processes contending for the lock without opening 600
      // HTTP requests at once, which exhausted the test budget on CI.
      { concurrency: 16 },
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(
      layerRuntime({
        api: { accountId: "local" },
        storage: { directory: storage },
      }).pipe(
        Layer.provideMerge(
          Layer.mergeAll(BunServices.layer, FetchHttpClient.layer),
        ),
      ),
    ),
  );

  try {
    const answers = await Effect.runPromise(withoutCredentials(program));
    expect(answers.filter((answer) => !answer.ok)).toEqual([]);
  } finally {
    rmSync(storage, { recursive: true, force: true });
  }
}, 60_000);
