import { describe, expect, test } from "bun:test";
import * as Curl from "../../src/app/domain/Curl.ts";
import * as Json from "../../src/app/domain/Json.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("Json", () => {
  test("a JSON body is laid out and its parts told apart", () => {
    const shown = Json.show(bytes('{"id":"evt_1","amount":4900,"ok":true}'));

    expect(shown._tag).toBe("Json");
    if (shown._tag !== "Json") return;
    expect(shown.tokens.map((token) => token.text).join("")).toBe(
      '{\n  "id": "evt_1",\n  "amount": 4900,\n  "ok": true\n}',
    );
    expect(
      shown.tokens
        .filter((token) => token.kind === "key")
        .map((token) => token.text),
    ).toEqual(['"id"', '"amount"', '"ok"']);
    expect(shown.tokens.find((token) => token.text === '"evt_1"')?.kind).toBe(
      "string",
    );
    expect(shown.tokens.find((token) => token.text === "4900")?.kind).toBe(
      "number",
    );
  });

  test("nesting is indented, and empty things stay on one line", () => {
    expect(
      Json.tokens({ data: { items: [1, { a: null }], none: [], blank: {} } })
        .map((token) => token.text)
        .join(""),
    ).toBe(
      [
        "{",
        '  "data": {',
        '    "items": [',
        "      1,",
        "      {",
        '        "a": null',
        "      }",
        "    ],",
        '    "none": [],',
        '    "blank": {}',
        "  }",
        "}",
      ].join("\n"),
    );
  });

  test("a body that is not JSON is shown as the text it is", () => {
    expect(Json.show(bytes("id=evt_1&type=ping"))).toEqual({
      _tag: "Text",
      text: "id=evt_1&type=ping",
      cut: false,
    });
    // A bare JSON string or number is text too: there is nothing to lay out.
    expect(Json.show(bytes("42"))._tag).toBe("Text");
  });

  test("a body with nothing in it, or that is not text, says so", () => {
    expect(Json.show(new Uint8Array())).toEqual({ _tag: "Empty" });
    expect(Json.show(new Uint8Array([0, 255, 254, 16]))).toEqual({
      _tag: "Binary",
      size: 4,
    });
  });

  test("a very long body is cut, and says it was", () => {
    const shown = Json.show(bytes("x".repeat(Json.maxShown + 10)));

    expect(shown._tag).toBe("Text");
    if (shown._tag !== "Text") return;
    expect(shown.text).toHaveLength(Json.maxShown);
    expect(shown.cut).toBe(true);
  });
});

describe("Curl", () => {
  const request = {
    method: "POST",
    headers: {
      "stripe-signature": "t=1,v1=abc",
      "content-type": "application/json",
      host: "in.example.com",
      "content-length": "17",
      "cf-connecting-ip": "203.0.113.9",
      traceparent: "00-cd9f-93c2-01",
    },
    body: bytes('{"name":"O\'Neil"}'),
  };

  test("writes the request as a command that sends it again", () => {
    expect(Curl.command("https://in.example.com/in/k3v8/stripe", request)).toBe(
      [
        "curl -X POST 'https://in.example.com/in/k3v8/stripe'",
        "  -H 'content-type: application/json'",
        "  -H 'stripe-signature: t=1,v1=abc'",
        `  --data-raw '{"name":"O'\\''Neil"}'`,
      ].join(" \\\n"),
    );
  });

  test("leaves out a body that cannot be typed, and says it did", () => {
    const command = Curl.command("http://localhost:4400/in/local/x", {
      method: "PUT",
      headers: {},
      body: new Uint8Array([0, 255, 254]),
    });

    expect(command).toBe(
      "curl -X PUT 'http://localhost:4400/in/local/x' \\\n  # the body is 3 bytes that are not text",
    );
  });

  test("a request with no body is the line alone", () => {
    expect(
      Curl.command("http://localhost:4400/in/local/ping", {
        method: "POST",
        headers: {},
        body: new Uint8Array(),
      }),
    ).toBe("curl -X POST 'http://localhost:4400/in/local/ping'");
  });
});
