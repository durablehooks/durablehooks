/** A local handler's answer reaches only the developer who asked, once:
 * bounded, made safe for a terminal, without what dh sent in headers or
 * the key, and never saved to the history the agent tools read. */
import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Path, Redacted, Schema } from "effect";
import * as Dev from "../src/Development.ts";
import { Session } from "../src/DevelopmentProject.ts";
import * as LocalAnswer from "../src/LocalAnswer.ts";

const esc = String.fromCodePoint(27);
const bidi = String.fromCodePoint(0x202e);
const text = (body: string, contentType: string | null = "text/plain") => ({
  contentType,
  bytes: new TextEncoder().encode(body),
  more: false,
});

test("terminal controls are shown as text, never acted on", () => {
  const shown = LocalAnswer.show(
    text("ok" + esc + "[2J\rforged" + bidi + "evil\r\nnext\tline"),
    [],
  );
  expect(shown.text).not.toContain(esc);
  expect(shown.text).not.toContain(bidi);
  expect(shown.text).not.toContain("\r");
  expect(shown.text).toContain("[2J");
  expect(shown.text).toContain("next  line");
});

test("response headers cannot echo a key or change terminal layout, even for binary replies", () => {
  const key = "whsec_devOnlySyntheticValue";
  for (const type of ["application/json", "image/png"]) {
    const shown = LocalAnswer.show(
      text("private", type + "; custom=" + key + bidi + esc + "[2J"),
      [key],
    );
    const summary = LocalAnswer.describe(200, shown);
    expect(summary).not.toContain(key);
    expect(summary).not.toContain(bidi);
    expect(summary).not.toContain(esc);
    expect(shown.text).toBe(type === "image/png" ? null : "private");
  }
});

test("short and overlapping header values are masked without reprocessing the replacement", () => {
  const shown = LocalAnswer.show(text("tokens 123456789 and red"), [
    "123456",
    "456789",
    "red",
  ]);
  expect(shown.text).toBe("tokens [redacted] and [redacted]");
});

test("values dh sent and the key are replaced, also escaped or cut off at the end", () => {
  const signature = "t=1,v1=abcdef0123456789";
  const key = "whsec_SyntheticKeyForTests0123456789abcdefgh";
  const shown = LocalAnswer.show(
    text(
      JSON.stringify({ got: signature, key }) +
        "\nslash " +
        JSON.stringify("a/b" + signature).slice(1, -1) +
        "\ncut " +
        key.slice(0, 20),
    ),
    [signature, key],
  );
  expect(shown.text).toContain("[redacted]");
  expect(shown.text).not.toContain("abcdef0123456789");
  expect(shown.text).not.toContain("SyntheticKey");
});

test("a body that is not text is not shown, and long text is cut", () => {
  expect(LocalAnswer.show(text("PNG", "image/png"), []).text).toBeNull();
  const many = LocalAnswer.show(
    text(Array.from({ length: 100 }, (_, i) => "line " + i).join("\n")),
    [],
  );
  expect(many.truncated).toBe(true);
  expect(many.text?.split("\n")).toHaveLength(30);
});

test("reading stops at the byte limit, whatever the handler sends", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("x".repeat(1024 * 1024)),
  });
  try {
    const raw = await new Promise<LocalAnswer.Raw>((resolve, reject) => {
      const req = request(
        server.url,
        { method: "POST", agent: false },
        (res) => void LocalAnswer.read(res).then(resolve),
      );
      req.on("error", reject);
      req.end();
    });
    expect(raw.bytes.byteLength).toBe(LocalAnswer.maxBytes);
    expect(raw.more).toBe(true);
  } finally {
    await server.stop(true);
  }
});

test("only an explicit request shows the answer, from the one call it already made, and nothing of it is saved", async () => {
  const dir = await mkdtemp(join(tmpdir(), "dh-answer-"));
  let calls = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      calls++;
      return new Response(
        "private detail " +
          esc +
          "[31m\nechoed " +
          (req.headers.get("stripe-signature") ?? ""),
        { status: 503, headers: { "content-type": "text/plain" } },
      );
    },
  });
  try {
    const key = Redacted.value(
      await Effect.runPromise(Dev.signingKey(dir, "stripe")),
    );
    const target = Schema.decodeUnknownSync(Session)({
      source: "stripe",
      to: server.url.origin + "/billing",
      preset: "stripe",
    });
    const project = { folder: dir, root: dir, targets: [target] };
    const run = <A, E>(effect: Effect.Effect<A, E, Path.Path>) =>
      Effect.runPromise(Effect.provide(effect, Path.layer));

    const quiet = await run(
      Dev.sendShowing({ source: "stripe", data: "{}" }, project, false),
    );
    expect(quiet.answer).toBeUndefined();
    expect(quiet.summary.hint).toContain("logs");
    expect(quiet.summary.attempts[0]?.sentHeaders).toContain(
      "stripe-signature",
    );

    const shown = await run(Dev.replayShowing(quiet.summary.id, project, true));
    expect(calls).toBe(2);
    expect(shown.answer?.text).toContain("private detail");
    expect(shown.answer?.text).toContain("echoed [redacted]");
    expect(shown.answer?.text).not.toContain(esc);
    // The summary an agent reads has no answer, and neither has history.
    expect(JSON.stringify(shown.summary)).not.toContain("private detail");
    for (const name of await readdir(dir)) {
      if (!name.endsWith(".json")) continue;
      const saved = await readFile(join(dir, name), "utf8");
      expect(saved).not.toContain("private detail");
      expect(saved).not.toContain(key);
    }
  } finally {
    await server.stop(true);
    await rm(dir, { recursive: true, force: true });
  }
});
