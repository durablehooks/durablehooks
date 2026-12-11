/**
 * The rule that keeps the integration and end-to-end layers off the clock.
 *
 * A test there proves wiring, so it waits for the event that shows a thing
 * happened (a log line, a queue's marker, a socket's frame, a row), never
 * for a guessed time: a wait that proves something did not happen passes
 * whether or not it would have, and every second of one is paid on every
 * run. Timing rules are unit tests with a `TestClock`. So `Effect.sleep`,
 * `Effect.delay`, `Bun.sleep`, `setTimeout`, `setInterval` and
 * `timers/promises` are refused in `test/integration`, `test/support`,
 * `e2e/journeys` and `e2e/support` (`bunfig.toml` scopes it), except the
 * waits named in the rule's `allow` list there, each by its file and its
 * call as written, with the reason nothing else can replace it. An entry
 * that no longer matches anything in its file is reported too, so the list
 * shrinks when a wait goes.
 *
 * It runs in `bun lint`, loaded from `bunfig.toml`.
 */

/** `<object>.<property>` names that wait on the clock. */
const waits = {
  Effect: new Set(["sleep", "delay"]),
  Bun: new Set(["sleep", "sleepSync"]),
};

/** Globals that wait on the clock, called or reached through `globalThis`. */
const timers = new Set(["setTimeout", "setInterval"]);

const timerModules = new Set(["timers/promises", "node:timers/promises"]);

const nameOf = (node) =>
  node.type === "Identifier"
    ? node.name
    : node.type === "Literal" && typeof node.value === "string"
      ? node.value
      : undefined;

const noWaiting = {
  meta: {
    type: "problem",
    messages: {
      wait: "{{call}} waits on the clock. Wait for the event that proves it instead (a log line, a queue's marker, a frame, a row) with eventually; a timing rule is a unit test with TestClock. A wait nothing can replace goes in the allow list of tests/no-waiting in bunfig.toml, with its reason.",
      stale:
        "The allow list of tests/no-waiting in bunfig.toml names `{{call}}` in this file, and nothing here matches it: remove the entry.",
    },
    schema: false,
  },
  create(context) {
    const filename = context.filename.replaceAll("\\", "/");
    const allowed = (context.options[0]?.allow ?? []).filter(
      (entry) =>
        typeof entry.reason === "string" &&
        entry.reason.trim() !== "" &&
        filename.endsWith(`/${entry.file}`),
    );
    const used = new Set();
    const check = (node, call) => {
      const entry = allowed.find((each) => each.call === call);
      if (entry === undefined) {
        context.report({ node, messageId: "wait", data: { call } });
      } else {
        used.add(entry);
      }
    };
    return {
      CallExpression(node) {
        const { callee } = node;
        const call = context.sourceCode.getText(node);
        if (callee.type === "Identifier" && timers.has(callee.name)) {
          check(node, call);
          return;
        }
        if (callee.type !== "MemberExpression") return;
        const object = nameOf(callee.object);
        const property = nameOf(callee.property);
        if (
          (object !== undefined && waits[object]?.has(property)) ||
          timers.has(property)
        ) {
          check(node, call);
        }
      },
      ImportDeclaration(node) {
        if (timerModules.has(node.source.value)) {
          check(node, context.sourceCode.getText(node));
        }
      },
      "Program:exit"(node) {
        for (const entry of allowed) {
          if (!used.has(entry)) {
            context.report({
              node,
              messageId: "stale",
              data: { call: entry.call },
            });
          }
        }
      },
    };
  },
};

export default {
  meta: { name: "tests" },
  rules: { "no-waiting": noWaiting },
};
