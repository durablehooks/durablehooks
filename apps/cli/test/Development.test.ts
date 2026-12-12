/** A customer outside the checkout can test a handler with no account or provider. */
import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { Schema } from "effect";
import { Summary } from "../src/Development.ts";
import { createHmac } from "node:crypto";

test("isolated projects simulate, fail, inspect and replay the same signed event", async () => {
  const base = await mkdtemp(join(tmpdir(), "dh-dev-"));
  const root = join(base, "app");
  await mkdir(root);
  const seen: {
    id: string | null;
    body: string;
    signature: string | null;
    time: string | null;
  }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const h = request.headers;
      seen.push({
        id: h.get("webhook-id"),
        body: await request.text(),
        signature: h.get("webhook-signature"),
        time: h.get("webhook-timestamp"),
      });
      return new Response("private customer data", {
        status: seen.length === 1 ? 500 : 200,
      });
    },
  });
  const run = async (cwd: string, ...args: string[]) => {
    const child = Bun.spawn(
      [
        process.execPath,
        resolve(import.meta.dir, "../src/main.ts"),
        ...args,
        "--json",
      ],
      {
        cwd,
        env: {
          PATH: process.env["PATH"] ?? "",
          DURABLEHOOKS_API_KEY: "ambient-key",
          DURABLEHOOKS_CONFIG_DIR: root,
          DURABLEHOOKS_HOSTED_API_URL: "http://127.0.0.1:1",
          DURABLEHOOKS_NO_UPDATE_CHECK: "1",
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(out + err).not.toContain("private customer data");
    expect(out + err).not.toContain("whsec_");
    return { code, out, err };
  };
  const ok = async (...args: Parameters<typeof run>) => {
    const r = await run(...args);
    expect(r.code, r.err).toBe(0);
    return r.out;
  };
  try {
    const other = join(base, "other");
    await mkdir(other);
    expect((await run(root, "dev", "--to", "https://example.org")).code).toBe(
      1,
    );
    const session = Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.Struct({ signingKeyFile: Schema.String })),
    )(await ok(root, "dev", "polar", "--to", server.url.href));
    const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Summary));
    expect(await ok(root, "dev")).toContain(session.signingKeyFile);
    const misplaced = await run(
      other,
      "trigger",
      "polar",
      "subscription.created",
      "--dev",
    );
    expect(misplaced.code).toBe(1);
    expect(misplaced.err).toContain("Run dh dev");
    expect(
      (await run(root, "trigger", "--dev", "--hosted", "--data", "{}")).code,
    ).toBe(1);
    const nested = join(root, "nested");
    await mkdir(nested);
    expect(await ok(nested, "dev")).toContain(session.signingKeyFile);
    for (const target of [
      ["-e", "env_00000000000000000000000000"],
      ["--api-url", "http://127.0.0.1:1"],
    ]) {
      const conflict = await run(
        nested,
        "trigger",
        "polar",
        ...target,
        "--data",
        "{}",
      );
      expect(conflict.err).toContain("--hosted");
      expect(conflict.err).toContain("--dev");
      expect(conflict.code).toBe(1);
    }
    expect(seen).toHaveLength(0);
    expect(
      (await run(nested, "trigger", "--wait", "--data", "{}")).err,
    ).toContain("--wait");
    expect(
      (await run(other, "trigger", "polar", "--hosted", "--repeat", "2")).err,
    ).toContain("--repeat");
    const first = await run(nested, "trigger", "polar", "subscription.created");
    expect(first.code).toBe(1);
    const delivery = decode(first.out);
    expect(delivery.attempts[0]?.status).toBe(500);
    expect((await run(other, "inspect", "latest")).code).toBe(1);
    const replayed = decode(await ok(root, "replay", delivery.id));
    expect(replayed.attempts.map((a) => a.status)).toEqual([500, 200]);
    expect(seen[0]?.body).toBe(seen[1]?.body);
    expect(seen[0]?.id).toBe(seen[1]?.id);
    const key = (await readFile(session.signingKeyFile, "utf8"))
      .trim()
      .slice(6);
    const signed = seen[0]!;
    expect(signed.signature).toBe(
      "v1," +
        createHmac("sha256", Buffer.from(key, "base64"))
          .update([signed.id, signed.time, signed.body].join("."))
          .digest("base64"),
    );
    await ok(root, "scenario", "polar", "subscription-lifecycle");
    const resource = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({ data: Schema.Struct({ id: Schema.String }) }),
      ),
    );
    const lifecycle = seen.slice(2).map((s) => resource(s.body).data.id);
    expect(lifecycle.length).toBeGreaterThan(2);
    expect(new Set(lifecycle).size).toBe(1);
    await ok(other, "dev", "books", "--to", server.url.href);
    const folder = join(other, ".durablehooks/fixtures/books");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "paid.json"), '{"amount":12}');
    const sub = join(other, "sub");
    await mkdir(sub);
    const repeated = decode(
      await ok(sub, "trigger", "books", "paid", "--repeat", "2"),
    );
    expect(repeated.attempts).toHaveLength(2);
    expect(decode(await ok(sub, "inspect", repeated.id)).attempts).toEqual(
      repeated.attempts,
    );
    expect(seen.at(-1)?.body).toBe('{"amount":12}');
    expect(seen.at(-1)?.body).toBe(seen.at(-2)?.body);
    expect(String(decode(await ok(other, "inspect", "latest")).source)).toBe(
      "books",
    );
    expect(String(decode(await ok(root, "inspect", "latest")).source)).toBe(
      "polar",
    );
    await ok(sub, "fixtures", "save", "latest", "--name", "copy");
    expect(
      JSON.parse(await readFile(join(folder, "copy.json"), "utf8")),
    ).toEqual({ amount: 0 });
    expect(
      (
        await run(
          other,
          "fixtures",
          "save",
          "latest",
          "--name",
          "copy",
          "--reviewed",
        )
      ).code,
    ).toBe(1);
    expect(await ok(other, "events", "shopify")).toContain("orders/paid");
    expect(await ok(other, "example", "shopify", "orders/paid")).toContain(
      "financial_status",
    );
    expect((await run(other, "example", "books", "../books/paid")).code).toBe(
      1,
    );
    // A new handler using the destination secret still receives the provider's event.
    await ok(
      other,
      "dev",
      "github",
      "--as",
      "standard-webhooks",
      "--to",
      server.url.href,
    );
    expect(await ok(sub, "events", "github")).toContain("push");
    expect(await ok(sub, "example", "github", "push")).toContain("repository");
    await ok(sub, "trigger", "github", "push", "--dev");
    expect(seen.at(-1)?.signature).toStartWith("v1,");
    expect(seen.at(-1)?.body).toContain("repository");
    // A project can name a source after its purpose, just like managed setup.
    await ok(other, "dev", "books", "--as", "polar", "--to", server.url.href);
    const events = await ok(sub, "events", "books");
    expect(events).toContain("subscription.active");
    expect(events).toContain("paid");
    expect(await ok(sub, "example", "books", "subscription.active")).toContain(
      "subscription.active",
    );
    const invoice = decode(
      await ok(sub, "trigger", "books", "subscription.active", "--dev"),
    );
    expect(String(invoice.source)).toBe("books");
    expect(seen.at(-1)?.signature).toStartWith("v1,");
    await ok(other, "scenario", "books", "subscription-lifecycle");
    expect(seen.at(-1)?.body).toContain("subscription.revoked");
    await ok(other, "dev", "--stop");
    expect((await run(other, "inspect", "latest")).code).toBe(1);
  } finally {
    await server.stop(true);
    await rm(base, { recursive: true, force: true });
  }
}, 30000);
