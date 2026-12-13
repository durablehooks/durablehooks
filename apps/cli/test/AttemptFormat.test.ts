/**
 * `dh attempt` for a person: the response read as text, laid out when it
 * is JSON and cut when it is long, a body that is not text described by
 * its size, and nothing printed that a terminal would obey or that could
 * let someone in.
 */
import { describe, expect, test } from "bun:test";
import { AttemptDetail } from "@durablehooks/delivery/application/AttemptDetail";
import {
  Attempt,
  maxResponseExcerptBytes,
  Responded,
  TimedOut,
  Unreachable,
} from "@durablehooks/delivery/domain/Attempt";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { DateTime } from "effect";
import * as AttemptFormat from "../src/AttemptFormat.ts";
import { replacement as r } from "../src/Printable.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

const responded = (
  body: Uint8Array,
  extra: Partial<ConstructorParameters<typeof Responded>[0]> = {},
) =>
  new Responded({
    status: 500,
    contentType: "application/json",
    bodyExcerpt: body,
    ...extra,
  });

const detail = (
  outcome: Attempt["outcome"],
  fields: Partial<ConstructorParameters<typeof Attempt>[0]> = {},
  sent: AttemptDetail["sent"] = null,
) =>
  new AttemptDetail({
    attempt: new Attempt({
      id: AttemptId.make("att_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
      deliveryId: DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
      number: 2,
      url: "https://example.test/hooks",
      startedAt: DateTime.makeUnsafe("2026-11-26T12:00:00Z"),
      durationMillis: 42,
      outcome,
      ...fields,
    }),
    sent,
  });

describe("an attempt's response", () => {
  test("reads as words and its body's text", () => {
    expect(
      AttemptFormat.detail(
        detail(
          responded(bytes('{"error":"down","retry":[]}'), {
            headers: {
              headers: [{ name: "content-type", value: "application/json" }],
              cut: false,
            },
          }),
        ),
      ),
    ).toBe(
      [
        "attempt 2 of dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC  att_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
        "2026-11-26T12:00:00.000Z  42ms  to https://example.test/hooks",
        "",
        "response  500  application/json",
        "  content-type: application/json",
        "",
        "body",
        "{",
        '  "error": "down",',
        '  "retry": []',
        "}",
        "",
        "sent",
        "  not recorded for this attempt",
      ].join("\n"),
    );
  });

  test("JSON keeps its strings and every digit of its numbers as given", () => {
    expect(
      AttemptFormat.excerptText(
        bytes('{"a, b":"{x: [1]}","n":12345678901234567890,"q":"\\"}"}'),
        { layOut: true },
      ),
    ).toBe(
      [
        "{",
        '  "a, b": "{x: [1]}",',
        '  "n": 12345678901234567890,',
        '  "q": "\\"}"',
        "}",
      ].join("\n"),
    );
  });

  test("text that is not JSON is shown as it came, lines and tabs kept", () => {
    expect(
      AttemptFormat.excerptText(bytes("Bad Gateway\r\n\tupstream down\n"), {
        layOut: true,
      }),
    ).toBe("Bad Gateway\n\tupstream down\n");
  });

  test("nothing a terminal would obey or reorder is printed", () => {
    expect(
      AttemptFormat.excerptText(bytes("a\u001B[2Jb\rc\u0007d\u009Be‮f⁦g‏h")),
    ).toBe(`a${r}[2Jb${r}c${r}d${r}e${r}f${r}g${r}h`);
  });

  test("a body that is not text is described by its size", () => {
    expect(
      AttemptFormat.excerptText(new Uint8Array([0xff, 0xfe, 0x00, 0x41])),
    ).toBe("(4 bytes, not text; use --json for base64)");
    expect(AttemptFormat.excerptText(new Uint8Array())).toBe("(empty)");
  });

  test("an excerpt cut inside a character loses that character, not its text", () => {
    // "é" is two bytes: the excerpt ends after its first.
    const text = "x".repeat(maxResponseExcerptBytes - 1) + "é";
    const excerpt = bytes(text).slice(0, maxResponseExcerptBytes);
    expect(AttemptFormat.mayBeCut(excerpt)).toBe(true);
    expect(AttemptFormat.excerptText(excerpt)).toBe(
      "x".repeat(maxResponseExcerptBytes - 1),
    );
    expect(AttemptFormat.detail(detail(responded(excerpt)))).toContain(
      `body  first ${maxResponseExcerptBytes} bytes kept; the response may be longer`,
    );
    // Short of the limit, a broken character is not text.
    expect(AttemptFormat.excerptText(bytes("é").slice(0, 1))).toBe(
      "(1 bytes, not text; use --json for base64)",
    );
  });

  test("a long body is cut to a number of lines, saying how many more there were", () => {
    const lines = Array.from({ length: 250 }, (_, index) => `line ${index}`);
    const shown = AttemptFormat.excerptText(bytes(lines.join("\n")), {
      layOut: true,
    }).split("\n");
    expect(shown).toHaveLength(AttemptFormat.maxBodyLines + 1);
    expect(shown.at(-2)).toBe(`line ${AttemptFormat.maxBodyLines - 1}`);
    expect(shown.at(-1)).toBe(
      "… 50 more lines; use --json for the whole excerpt",
    );
  });

  test("a header that may be a credential shows only that it was there, and a long value is shortened", () => {
    const said = AttemptFormat.detail(
      detail(
        responded(bytes("{}"), {
          headers: {
            headers: [
              { name: "authorization", value: "Bearer abc" },
              { name: "x-api-key", value: "key_1" },
              { name: "x-auth-token", value: "tok_1" },
              { name: "set-cookie", value: null },
              { name: "x-trace", value: "t".repeat(300) },
            ],
            cut: true,
          },
        }),
      ),
    );
    expect(said).toContain("  authorization: (hidden)");
    expect(said).toContain("  x-api-key: (hidden)");
    expect(said).toContain("  x-auth-token: (hidden)");
    expect(said).toContain("  set-cookie: (not kept)");
    expect(said).toContain(
      `  x-trace: ${"t".repeat(AttemptFormat.maxHeaderValue)}…`,
    );
    expect(said).toContain("  (more headers were not kept)");
    for (const never of ["abc", "key_1", "tok_1"]) {
      expect(said).not.toContain(never);
    }
  });

  test("a redirect's location keeps its path but never a query value", () => {
    const said = AttemptFormat.detail(
      detail(
        responded(bytes(""), {
          headers: {
            headers: [
              {
                name: "location",
                value: "https://user:pw@example.com/next?token=tok_1&a=b#frag",
              },
              { name: "Content-Location", value: "/done?code=code_1" },
            ],
            cut: false,
          },
        }),
      ),
    );
    expect(said).toContain(
      "  location: https://***@example.com/next?token=***&a=***",
    );
    expect(said).toContain("  Content-Location: /done?code=***");
    for (const never of ["tok_1", "code_1", "pw", "frag"]) {
      expect(said).not.toContain(never);
    }
  });

  test("a location on another host without a scheme loses its user name and password", () => {
    const said = AttemptFormat.detail(
      detail(
        responded(bytes(""), {
          headers: {
            headers: [
              {
                name: "location",
                value: "//user:pass@example.invalid/path?t=1#fragment",
              },
              {
                name: "content-location",
                value: "\\\\user:pass@example.invalid/back?t=1",
              },
              { name: "location", value: "/\t/user:pass@example.invalid/" },
              { name: "location", value: "//user:pass@[bad/path?t=1" },
              { name: "location", value: "next?t=1" },
            ],
            cut: false,
          },
        }),
      ),
    );
    expect(said).toContain("  location: //***@example.invalid/path?t=***");
    expect(said).toContain(
      "  content-location: //***@example.invalid/back?t=***",
    );
    expect(said).toContain("  location: //***@example.invalid/\n");
    expect(said).toContain("  location: //***\n");
    expect(said).toContain("  location: next?t=***");
    for (const never of ["pass", "fragment", "t=1", "[bad"]) {
      expect(said).not.toContain(never);
    }
  });

  test("headers from before they were kept say so", () => {
    expect(AttemptFormat.detail(detail(responded(bytes("{}"))))).toContain(
      "  headers not recorded for this attempt",
    );
  });

  test("an attempt with no answer says why", () => {
    expect(
      AttemptFormat.detail(
        detail(new Unreachable({ reason: "refused\u001B[2J" }), { url: null }),
      ),
    ).toBe(
      [
        "attempt 2 of dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC  att_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
        "2026-11-26T12:00:00.000Z  42ms",
        "",
        `no response: unreachable (refused${r}[2J)`,
        "",
        "sent",
        "  not recorded for this attempt",
      ].join("\n"),
    );
    expect(
      AttemptFormat.detail(detail(new TimedOut({ afterMillis: 10_000 }))),
    ).toContain("no response: timed out after 10000ms");
  });
});

describe("where it went", () => {
  test("a user name, password and query values are not shown", () => {
    expect(
      AttemptFormat.shownUrl(
        "https://me:pw@example.test:8443/hooks/in?token=abc&x=1#frag",
      ),
    ).toBe("https://***@example.test:8443/hooks/in?token=***&x=***");
    expect(AttemptFormat.shownUrl("http://localhost:3000/hooks")).toBe(
      "http://localhost:3000/hooks",
    );
    expect(AttemptFormat.shownUrl("not a url\u001B")).toBe(`not a url${r}`);
  });
});

describe("what was sent", () => {
  test("our headers with their values, a signature described, the request's named", () => {
    const said = AttemptFormat.detail(
      detail(
        responded(bytes("")),
        {},
        {
          added: [
            { _tag: "Shown", name: "webhook-id", value: "msg_1" },
            {
              _tag: "Signature",
              name: "webhook-signature",
              signers: [
                {
                  _tag: "Ours",
                  secrets: [
                    { lastFour: "a3f9", standing: "current" },
                    { lastFour: "77b0", standing: "previous" },
                  ],
                },
              ],
            },
            {
              _tag: "Signature",
              name: "stripe-signature",
              signers: [
                {
                  _tag: "Fresh",
                  scheme: "stripe",
                  secrets: [{ lastFour: "", standing: "current" }],
                },
                { _tag: "Senders" },
              ],
            },
          ],
          forwarded: ["content-type", "user-agent"],
        },
      ),
    );
    expect(said).toContain(
      [
        "sent, beside the request's own headers",
        "  webhook-id: msg_1",
        "  webhook-signature: signed with your destination's secret ending a3f9, also the previous secret ending 77b0",
        "  stripe-signature: stripe signature made with the source's secret; the sender's own signature, as it came",
        "  forwarded from the request: content-type, user-agent",
      ].join("\n"),
    );
    expect(said).toContain("body\n(empty)");
  });
});
