/** Listener output is shared: an address never prints its credentials, query or fragment. */
import { describe, expect, test } from "bun:test";
import * as ShownUrl from "../src/ShownUrl.ts";

describe("ShownUrl.shown", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["http://127.0.0.1:3000/hook", "http://127.0.0.1:3000/hook"],
    [
      "http://127.0.0.1:3000/hook?sample=synthetic_131",
      "http://127.0.0.1:3000/hook?…",
    ],
    [
      "http://localhost:3000/hook#access_token=t0k",
      "http://localhost:3000/hook?…",
    ],
    ["https://user:hunter2@api.example.test/v1", "https://api.example.test/v1"],
    [
      "https://user:hunter2@api.example.test/?key=k1",
      "https://api.example.test/?…",
    ],
    ["http://[::1]:4822", "http://[::1]:4822"],
    ["http://[::1]:4822/", "http://[::1]:4822/"],
    ["https://api.example.test", "https://api.example.test"],
    [
      "wss://relay.example.test/v1/relay?listener=lsn_1&machine=m",
      "wss://relay.example.test/v1/relay?…",
    ],
    // Not a URL `URL` reads: still cut at the query and the user's part.
    ["http://us er:pw@exa mple/x?token=t0k", "http://exa mple/x?…"],
  ];
  for (const [url, expected] of cases)
    test(`${url} prints as ${expected}`, () => {
      expect(ShownUrl.shown(url)).toBe(expected);
    });

  test("control characters in a path are not printed", () => {
    expect(
      ShownUrl.shown("http://localhost/a\u001b[31m?x\u001b"),
    ).not.toContain("\u001b");
  });
});

describe("ShownUrl.scrubbed", () => {
  test("an HTTP client's error keeps what failed and where, not the query", () => {
    const said = ShownUrl.scrubbed(
      "Transport error (POST http://127.0.0.1:9/hook?sample=synthetic_131): Unable to connect.",
    );
    expect(said).toBe(
      "Transport error (POST http://127.0.0.1:9/hook?…): Unable to connect.",
    );
  });

  test("every URL in a message, with the sentence's own punctuation kept", () => {
    const said = ShownUrl.scrubbed(
      "Tried https://a:b@one.test/x?k=1, then 'ws://[::1]:9/r?t=2'. See http://three.test.",
    );
    expect(said).toBe(
      "Tried https://one.test/x?…, then 'ws://[::1]:9/r?…'. See http://three.test.",
    );
    for (const secret of ["k=1", "a:b", "t=2"])
      expect(said).not.toContain(secret);
  });

  test("text without a URL is unchanged", () => {
    expect(ShownUrl.scrubbed("the connection could not be opened")).toBe(
      "the connection could not be opened",
    );
  });
});
