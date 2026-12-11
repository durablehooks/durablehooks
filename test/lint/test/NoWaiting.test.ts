/**
 * The rule of `lint/plugin.js` that keeps the integration and end-to-end
 * layers off the clock: what it reports, given the syntax tree of a line a
 * test might hold, and its allow list. The trees are written out by hand,
 * in the shape the linter hands a rule, each with the text it was read
 * from, so the test needs no parser.
 */
import { describe, expect, test } from "bun:test";
import plugin from "../plugin.js";

type Node = Record<string, unknown> & {
  readonly type: string;
  readonly text?: string;
};

interface Allowed {
  readonly file: string;
  readonly call: string;
  readonly reason?: string;
}

/** The reports the rule makes of a file holding these nodes, in order. */
const reports = (
  filename: string,
  nodes: ReadonlyArray<Node>,
  allow: ReadonlyArray<Allowed> = [],
): ReadonlyArray<string> => {
  const found: Array<string> = [];
  const visitors = plugin.rules["no-waiting"].create({
    filename,
    options: [{ allow }],
    sourceCode: { getText: (node: Node) => node.text ?? "" },
    report: (report) =>
      found.push(`${report.messageId}: ${report.data?.["call"] ?? ""}`),
  }) as Record<string, ((node: Node) => void) | undefined>;
  for (const node of nodes) visitors[node.type]?.(node);
  visitors["Program:exit"]?.({ type: "Program" });
  return found;
};

const identifier = (name: string): Node => ({ type: "Identifier", name });
/** `<object>.<property>(<argument>)`, read from `text`. */
const member = (object: string, property: string, argument: string): Node => ({
  type: "CallExpression",
  text: `${object}.${property}(${argument})`,
  callee: {
    type: "MemberExpression",
    computed: false,
    object: identifier(object),
    property: identifier(property),
  },
  arguments: [],
});
const bare = (name: string, text: string): Node => ({
  type: "CallExpression",
  text,
  callee: identifier(name),
  arguments: [],
});

const file = "/repo/test/integration/usage-object.test.ts";

describe("tests/no-waiting", () => {
  test('refuses the wait usage-object.test.ts once held: Effect.sleep("1500 millis")', () => {
    expect(reports(file, [member("Effect", "sleep", '"1500 millis"')])).toEqual(
      ['wait: Effect.sleep("1500 millis")'],
    );
  });

  test("refuses every way to wait on the clock", () => {
    expect(
      reports(file, [
        member("Effect", "delay", '"1 second"'),
        member("Bun", "sleep", "1000"),
        member("Bun", "sleepSync", "1000"),
        bare("setTimeout", "setTimeout(done, 1000)"),
        bare("setInterval", "setInterval(tick, 50)"),
        member("globalThis", "setTimeout", "done"),
        {
          type: "ImportDeclaration",
          text: 'import { setTimeout } from "node:timers/promises";',
          source: { type: "Literal", value: "node:timers/promises" },
        },
      ]),
    ).toEqual([
      'wait: Effect.delay("1 second")',
      "wait: Bun.sleep(1000)",
      "wait: Bun.sleepSync(1000)",
      "wait: setTimeout(done, 1000)",
      "wait: setInterval(tick, 50)",
      "wait: globalThis.setTimeout(done)",
      'wait: import { setTimeout } from "node:timers/promises";',
    ]);
  });

  test("leaves a wait for an event alone", () => {
    expect(
      reports(file, [
        member("Effect", "retry", "{ times: 100 }"),
        member("Stack", "eventually", "read, until, what"),
        bare("sleepy", "sleepy()"),
      ]),
    ).toEqual([]);
  });

  test("lets through a wait the allow list names, in its file, with a reason", () => {
    const allow = [
      {
        file: "test/integration/relay.test.ts",
        call: "Effect.sleep(evictionWait)",
        reason: "eviction is workerd's own timer",
      },
    ];
    const wait = member("Effect", "sleep", "evictionWait");
    expect(
      reports("/repo/test/integration/relay.test.ts", [wait], allow),
    ).toEqual([]);
    // Another file, another call, or no reason: refused.
    expect(reports(file, [wait], allow)).toEqual([
      "wait: Effect.sleep(evictionWait)",
    ]);
    expect(
      reports(
        "/repo/test/integration/relay.test.ts",
        [member("Effect", "sleep", '"12 seconds"')],
        allow,
      ),
    ).toEqual([
      'wait: Effect.sleep("12 seconds")',
      "stale: Effect.sleep(evictionWait)",
    ]);
    expect(
      reports(
        "/repo/test/integration/relay.test.ts",
        [wait],
        [{ ...allow[0]!, reason: " " }],
      ),
    ).toEqual(["wait: Effect.sleep(evictionWait)"]);
  });

  test("reports an entry of the allow list nothing in its file matches", () => {
    expect(
      reports(
        "/repo/test/integration/relay.test.ts",
        [],
        [
          {
            file: "test/integration/relay.test.ts",
            call: "Effect.sleep(evictionWait)",
            reason: "eviction",
          },
        ],
      ),
    ).toEqual(["stale: Effect.sleep(evictionWait)"]);
  });
});

describe("tests/no-env-writes", () => {
  const envReports = (nodes: ReadonlyArray<Node>): ReadonlyArray<string> => {
    const found: Array<string> = [];
    const visitors = plugin.rules["no-env-writes"].create({
      filename: "/repo/test/integration/usage.test.ts",
      options: [],
      sourceCode: { getText: (node: Node) => node.text ?? "" },
      report: (report) => found.push(report.messageId),
    }) as Record<string, ((node: Node) => void) | undefined>;
    for (const node of nodes) visitors[node.type]?.(node);
    return found;
  };
  const processEnv = (key: Node): Node => ({
    type: "MemberExpression",
    object: {
      type: "MemberExpression",
      object: { type: "Identifier", name: "process" },
      property: { type: "Identifier", name: "env" },
    },
    property: key,
  });

  test("refuses setting, defaulting and deleting a variable", () => {
    expect(
      envReports([
        {
          type: "AssignmentExpression",
          operator: "=",
          left: processEnv({ type: "Identifier", name: "DURABLEHOOKS_AUTH" }),
        },
        {
          type: "AssignmentExpression",
          operator: "??=",
          left: processEnv({
            type: "Literal",
            value: "DURABLEHOOKS_RETRY_SECONDS",
          }),
        },
        {
          type: "UnaryExpression",
          operator: "delete",
          argument: processEnv({
            type: "Identifier",
            name: "DURABLEHOOKS_AUTH",
          }),
        },
      ]),
    ).toEqual(["write", "write", "write"]);
  });

  test("lets a file read a variable, and write anything else", () => {
    expect(
      envReports([
        {
          type: "AssignmentExpression",
          operator: "=",
          left: { type: "Identifier", name: "settings" },
        },
        {
          type: "UnaryExpression",
          operator: "delete",
          argument: {
            type: "MemberExpression",
            object: { type: "Identifier", name: "headers" },
            property: { type: "Identifier", name: "cookie" },
          },
        },
      ]),
    ).toEqual([]);
  });
});
