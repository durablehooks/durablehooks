/**
 * How the control plane's find reads what an operator pasted. The browser
 * runs the same function to refuse a secret before sending it, so the table
 * is the contract between the two.
 */
import { describe, expect, test } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { ApiKeyId } from "../src/domain/ApiKey.ts";
import { EnvironmentSlug } from "../src/domain/EnvironmentSlug.ts";
import * as FindQuery from "../src/domain/FindQuery.ts";

const environmentId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const keyId = ApiKeyId.make("key_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const slug = EnvironmentSlug.make("a1b2c3d4e5f6");
const secret = "dh_Qm9vbXNoYWthbGFrYS1ib29tc2hha2FsYWthLWJvb20";

const cases: ReadonlyArray<readonly [string, string, FindQuery.FindQuery]> = [
  ["nothing", "", { _tag: "Empty" }],
  ["only space", "  \t ", { _tag: "Empty" }],
  ["a whole secret", secret, { _tag: "Secret" }],
  ["a whole secret, with space around it", `  ${secret}\n`, { _tag: "Secret" }],
  [
    "a secret in an Authorization header",
    `Authorization: Bearer ${secret}`,
    { _tag: "Secret" },
  ],
  [
    "a secret in a URL's query",
    `https://api.example.test/v1?token=${secret}`,
    { _tag: "Secret" },
  ],
  ["one character more than a hint", "dh_abc1234", { _tag: "Secret" }],
  ["a secret with an ellipsis after it", `${secret}…`, { _tag: "Secret" }],
  ["a hint, whole", "dh_abc123", { _tag: "KeyHint", hint: "dh_abc123" }],
  [
    "a hint as owners are shown it",
    "dh_abc123…",
    { _tag: "KeyHint", hint: "dh_abc123" },
  ],
  [
    "a hint with three dots",
    "dh_abc123...",
    { _tag: "KeyHint", hint: "dh_abc123" },
  ],
  ["the start of a hint", "dh_ab", { _tag: "KeyHint", hint: "dh_ab" }],
  ["the prefix alone", "dh_", { _tag: "Text", text: "dh_" }],
  [
    "an environment's identifier",
    environmentId,
    { _tag: "EnvironmentId", id: environmentId },
  ],
  ["a key's identifier", keyId, { _tag: "ApiKeyId", id: keyId }],
  [
    "an ingest URL with a source",
    `https://in.example.test/in/${slug}/stripe`,
    { _tag: "IngestAddress", slug },
  ],
  [
    "an ingest URL without a source",
    `https://in.example.test/in/${slug}`,
    { _tag: "IngestAddress", slug },
  ],
  [
    "an ingest URL with a query",
    `http://localhost:4400/in/${slug}?x=1`,
    { _tag: "IngestAddress", slug },
  ],
  [
    "an ingest path",
    `/in/${slug}/github/push`,
    { _tag: "IngestAddress", slug },
  ],
  [
    "an ingest path without its first slash",
    `in/${slug}`,
    { _tag: "IngestAddress", slug },
  ],
  [
    "an ingest URL whose address is no slug",
    "https://in.example.test/in/local/stripe",
    // Not a slug, so not an address the find knows: a URL like any other.
    { _tag: "Text", text: "in.example.test" },
  ],
  ["a slug", slug, { _tag: "Slug", slug }],
  [
    "a slug in capitals is not one",
    slug.toUpperCase(),
    { _tag: "Text", text: slug.toUpperCase() },
  ],
  [
    "a fragment of an address",
    "  mara@exa ",
    { _tag: "Text", text: "mara@exa" },
  ],
  ["a workspace's name", "Acme Ltd", { _tag: "Text", text: "Acme Ltd" }],
  [
    "a URL that is not an ingest address keeps only its host",
    "https://user:hunter2@hooks.example.test/services/T0/B0/s3cr3t?token=t0p",
    { _tag: "Text", text: "hooks.example.test" },
  ],
  [
    "a web address written without its slashes is a URL all the same",
    "https:hooks.example.test/services/T0/B0/s3cr3t?token=t0p",
    { _tag: "Text", text: "hooks.example.test" },
  ],
  [
    "text with a URL in it is read as the URL's host alone",
    "failing: https://hooks.example.test/services/T0/B0/s3cr3t for Acme",
    { _tag: "Text", text: "hooks.example.test" },
  ],
  [
    "a URL with a tab or a line break inside it is a URL all the same",
    "https:\thooks.example.test/services/T0/\nB0/s3cr3t?token=t0p",
    { _tag: "Text", text: "hooks.example.test" },
  ],
  [
    "a URL on the line after a word is still found",
    "Ticket\nhttps:\thooks.example.test/services/T0/B0/s3cr3t?token=t0p",
    { _tag: "Text", text: "hooks.example.test" },
  ],
  [
    "and so is a socket's address there",
    "Ticket\nwss:\thooks.example.test/services/T0/B0/s3cr3t?token=t0p",
    { _tag: "Text", text: "hooks.example.test" },
  ],
  [
    "a URL pasted with spaces in it keeps nothing after its host",
    "https://hooks.example.test/path with spaces?token=t0p",
    { _tag: "Text", text: "hooks.example.test" },
  ],
  [
    "a name with a colon is text",
    "Acme: Corp",
    { _tag: "Text", text: "Acme: Corp" },
  ],
  [
    "a URL with a port keeps it",
    "http://localhost:3000/webhooks",
    { _tag: "Text", text: "localhost:3000" },
  ],
  [
    "the sign-in system's identifier",
    "Xq3fD8kLmN2pR7sT9vW1yZ4bC6eG0hJ5",
    { _tag: "Text", text: "Xq3fD8kLmN2pR7sT9vW1yZ4bC6eG0hJ5" },
  ],
  [
    "an address with dh_ inside a word",
    "adh_something@example.test",
    { _tag: "Text", text: "adh_something@example.test" },
  ],
];

describe("FindQuery.read", () => {
  for (const [name, text, expected] of cases) {
    test(name, () => {
      expect(FindQuery.read(text)).toEqual(expected);
    });
  }

  test("a secret keeps nothing of the text", () => {
    expect(JSON.stringify(FindQuery.read(secret))).not.toContain(
      secret.slice(3),
    );
  });
});

describe("FindQuery.sent", () => {
  const sent = (text: string) => FindQuery.sent(FindQuery.read(text));

  test("nothing and a secret are never sent", () => {
    expect(sent("  ")).toBeNull();
    expect(sent(secret)).toBeNull();
    expect(sent(`Authorization: Bearer ${secret}`)).toBeNull();
  });

  test("an ingest URL is sent as its path to the slug, and no more", () => {
    expect(
      sent(
        `https://sender:hunter2@in.example.test/in/${slug}/stripe?token=t0p`,
      ),
    ).toBe(`/in/${slug}`);
  });

  test("what is sent is read again as the same thing", () => {
    for (const text of [
      `https://in.example.test/in/${slug}/stripe`,
      slug,
      keyId,
      "dh_abc123…",
      "Acme Ltd",
    ]) {
      const first = FindQuery.read(text);
      expect(FindQuery.read(FindQuery.sent(first) ?? "")).toEqual(first);
    }
  });
});
