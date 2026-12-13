/** Listener output is shared: an address never prints its credentials, query or fragment. */
import { describe, expect, test } from "bun:test";
import * as ShownUrl from "../src/ShownUrl.ts";

describe("ShownUrl.shown", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    [
      "http://name:pw@localhost/hook?x=left)tail'quoted#frag",
      "http://localhost/hook?…",
    ],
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
    // Not a URL `URL` reads: omit it entirely.
    ["http://us er:pw@exa mple/x?token=t0k", "[invalid URL]"],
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
