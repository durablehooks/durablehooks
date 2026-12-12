/**
 * **Copy agent prompt**: what a coding agent is told to build, with our
 * signature check in the dashboard's own words, the address and docs of
 * this environment, and never anything shaped like a secret, a key or a
 * token. A prompt is pasted into tools that keep it, so a secret in it
 * would leak; the variable the secret is read from is named instead.
 */
import { describe, expect, test } from "bun:test";
import * as AgentPrompt from "../../src/app/domain/AgentPrompt.ts";
import * as VerifySnippets from "../../src/app/domain/VerifySnippets.ts";

const input: AgentPrompt.Input = {
  address: "https://in.acme.test/in/k3v8q2x9/hello",
  source: "hello",
  origin: "https://durablehooks.example",
};
const prompt = AgentPrompt.build(input);

/** What in `text` is shaped like a secret, a key or a token. */
const secretShaped = (text: string): ReadonlyArray<string> =>
  [
    // A signing secret: whsec_ and its key, in base64.
    /whsec_[A-Za-z0-9+/=]{8,}/,
    // An API key.
    /\bdh_[A-Za-z0-9_]{8,}/,
    // A bearer token.
    /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
  ].flatMap((shape) => text.match(shape) ?? []);

describe("the agent prompt", () => {
  test.each([
    ["what to build", "A POST route"],
    [
      "checks the signature before acting",
      "Check the signature on every request",
    ],
    ["acknowledges only after safe handoff", "durable queue has accepted it"],
    ["tests a local handler", "dh dev sample --as standard-webhooks"],
    ["tests duplicate deliveries", "--repeat 2 --json"],
    ["tests a failed signature", "--fault tampered"],
    ["where webhooks come from", input.address],
    ["the source", "`hello`"],
    ["the secret's variable", `\`${VerifySnippets.variable}\``],
    [
      "the signed deliveries docs",
      "https://durablehooks.example/docs/signed-deliveries",
    ],
    ["the quickstart", "https://durablehooks.example/docs/quickstart"],
  ])("says %s", (_, text) => {
    expect(prompt).toContain(text);
  });

  test.each(VerifySnippets.snippets.map((snippet) => [snippet.label, snippet]))(
    "has the %s snippet, word for word",
    (_, snippet) => {
      expect(prompt).toContain(snippet.code);
      if (snippet.install !== null) {
        expect(prompt).toContain(snippet.install);
      }
    },
  );

  test("links only docs pages that exist", async () => {
    for (const path of Object.values(AgentPrompt.docs)) {
      const name = path.replace("/docs/", "");
      const file = Bun.file(
        new URL(`../../content/docs/${name}.md`, import.meta.url),
      );
      expect(await file.exists()).toBe(true);
    }
  });

  test("holds nothing shaped like a secret, a key or a token", () => {
    expect(secretShaped(prompt)).toEqual([]);
  });

  test("the check would catch one", () => {
    for (const planted of [
      "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
      "dh_live_4f9a2c7e1b3d5f60",
      "Authorization: Bearer abcdefgh12345678",
    ]) {
      expect(
        secretShaped(AgentPrompt.build({ ...input, source: planted })),
      ).not.toEqual([]);
    }
  });

  test("the same address and origin give the same prompt", () => {
    expect(AgentPrompt.build({ ...input })).toBe(prompt);
  });
});
