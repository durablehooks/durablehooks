/**
 * The design rules of `lint/plugin.js`: what each reports, given the
 * syntax tree of a line a person might write. The trees are written out by
 * hand, in the shape the linter hands a rule, so the test needs no parser.
 */
import { describe, expect, test } from "bun:test";
import plugin from "../../lint/plugin.js";

interface Report {
  readonly messageId: string;
}

type Node = Record<string, unknown> & { readonly type: string };

/** The reports a rule makes of one node, visited as the linter visits it. */
const reports = (
  rule: keyof typeof plugin.rules,
  node: Node,
): ReadonlyArray<string> => {
  const found: Array<Report> = [];
  const visitors = plugin.rules[rule].create({
    report: (report: Report) => found.push(report),
  }) as Record<string, ((node: Node) => void) | undefined>;
  visitors[node.type]?.(node);
  return found.map((report) => report.messageId);
};

const text = (value: string): Node => ({ type: "Literal", value });
const identifier = (name: string): Node => ({ type: "Identifier", name });
const cn = (...args: ReadonlyArray<Node>): Node => ({
  type: "CallExpression",
  callee: identifier("cn"),
  arguments: args,
});
/** `<receiver>.<method>(...args)`. */
const method = (name: string, ...args: ReadonlyArray<Node>): Node => ({
  type: "CallExpression",
  callee: {
    type: "MemberExpression",
    computed: false,
    object: identifier("h"),
    property: identifier(name),
  },
  arguments: args,
});
/** One property of an object literal: `{ <key>: <value> }`. */
const property = (key: string, value: Node): Node => ({
  type: "Property",
  computed: false,
  key: identifier(key),
  value,
});

describe("web/classes-through-cn", () => {
  test("refuses a class written straight into .class()", () => {
    expect(
      reports("classes-through-cn", method("class", text("flex gap-2"))),
    ).toEqual(["direct"]);
    expect(
      reports("classes-through-cn", method("class", cn(text("flex gap-2")))),
    ).toEqual([]);
  });

  test("refuses a class set as an attribute", () => {
    expect(
      reports(
        "classes-through-cn",
        method("attr", text("class"), text("flex")),
      ),
    ).toEqual(["attribute"]);
  });

  test("refuses a component's class option written as text", () => {
    expect(
      reports("classes-through-cn", property("class", text("mt-2"))),
    ).toEqual(["option"]);
    // A choice between two classes is text too.
    expect(
      reports(
        "classes-through-cn",
        property("class", {
          type: "ConditionalExpression",
          test: identifier("open"),
          consequent: text("block"),
          alternate: text("hidden"),
        }),
      ),
    ).toEqual(["option"]);
  });

  test("lets a class option through cn, or passed on from a caller", () => {
    expect(
      reports("classes-through-cn", property("class", cn(text("mt-2")))),
    ).toEqual([]);
    expect(
      reports(
        "classes-through-cn",
        property("class", {
          type: "MemberExpression",
          computed: false,
          object: identifier("options"),
          property: identifier("class"),
        }),
      ),
    ).toEqual([]);
    // Only the property named `class` is a class.
    expect(
      reports("classes-through-cn", property("variant", text("outline"))),
    ).toEqual([]);
  });
});

describe("web/no-style-attribute", () => {
  test("refuses a style attribute, in either form", () => {
    expect(
      reports(
        "no-style-attribute",
        method("attr", text("style"), text("color: red")),
      ),
    ).toEqual(["style"]);
    expect(
      reports(
        "no-style-attribute",
        method("attrs", {
          type: "ObjectExpression",
          properties: [property("style", text("color: red"))],
        }),
      ),
    ).toEqual(["style"]);
  });

  test("lets other attributes be", () => {
    expect(
      reports(
        "no-style-attribute",
        method("attr", text("href"), text("/docs")),
      ),
    ).toEqual([]);
  });
});
