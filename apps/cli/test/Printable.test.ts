/**
 * A label someone else chose, as `dh` prints it: without the control
 * characters a terminal would obey, and otherwise as it is.
 */
import { describe, expect, test } from "bun:test";
import { DateTime } from "effect";
import { Presence, Listening } from "@durablehooks/api/Presence";
import { ListenerId } from "@durablehooks/delivery/domain/ListenerId";
import { Anyone } from "@durablehooks/tenancy/domain/Principal";
import * as ListenerFormat from "../src/ListenerFormat.ts";
import * as ListenRules from "../src/ListenRules.ts";
import { Option } from "effect";
import { printable, printableText, replacement } from "../src/Printable.ts";

const r = replacement;

describe("printable", () => {
  const cases: ReadonlyArray<readonly [string, string, string]> = [
    ["a plain name", "Mara's MacBook", "Mara's MacBook"],
    ["letters beyond ASCII", "Zoë の MacBook 💻", "Zoë の MacBook 💻"],
    [
      "a newline, which would forge a row",
      "mine\nenv_x  /in/y  prod",
      `mine${r}env_x  /in/y  prod`,
    ],
    [
      "a carriage return, which would overwrite the line",
      "mine\rgone",
      `mine${r}gone`,
    ],
    ["an escape sequence", "\u001B[2J\u001B[31mred", `${r}[2J${r}[31mred`],
    ["a bell, a backspace and a tab", "a\u0007b\u0008c\td", `a${r}b${r}c${r}d`],
    ["a null", "a\u0000b", `a${r}b`],
    ["delete", "a\u007Fb", `a${r}b`],
    [
      "the C1 set, where CSI is one character",
      "a\u009B31mb\u0080\u009F",
      `a${r}31mb${r}${r}`,
    ],
    ["the characters either side of the sets", " ~ ", " ~ "],
  ];
  for (const [what, name, expected] of cases) {
    test(what, () => {
      expect(printable(name)).toBe(expected);
    });
  }
});

describe("printableText", () => {
  test("keeps lines and tabs, reads CRLF as a line, and replaces the rest", () => {
    expect(printableText("a\r\n\tb\nc\rd\u001B[2Je\u202Ef")).toBe(
      `a\n\tb\nc${r}d${r}[2Je${r}f`,
    );
  });
});

describe("a machine's name, where dh prints it", () => {
  const hostile = "laptop\n\u001B[2Jgone";
  const safe = `laptop${r}${r}[2Jgone`;

  test("dh listener", () => {
    const at = DateTime.makeUnsafe("2026-11-30T12:00:00Z");
    const said = ListenerFormat.presence(
      new Presence({
        listening: new Listening({
          listener: ListenerId.make("lsn_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
          machine: hostile,
          principal: new Anyone({}),
          connectedAt: at,
          heardAt: at,
          online: true,
        }),
      }),
    );
    expect(said).toContain(`${safe}  online`);
    expect(said).not.toContain("\u001B");
    expect(said.split("\n")[0]).toBe(`${safe}  online`);
  });

  test("the line that says who took over", () => {
    const said = ListenRules.stopMessage({
      _tag: "Superseded",
      machine: Option.some(hostile),
    });
    expect(said).toBe(`Stopped: ${safe} took over listening.`);
  });
});
