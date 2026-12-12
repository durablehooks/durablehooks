/** `dh demo`: the local loop on a handler of its own, before a person
 * points `dh dev` at theirs. What it does and keeps apart is `Demo.ts`'s;
 * this module says it. The demo's delivery IDs are only in `--json`: its
 * history is gone when it ends, so `dh inspect` could not find them. */
import { tmpdir } from "node:os";
import { Console, Effect } from "effect";
import { Command } from "effect/cli";
import * as Demo from "../Demo.ts";
import { show } from "../Dh.ts";

const describe = (r: Demo.Report) =>
  [
    "Polar " + r.event + " → demo handler " + r.handler,
    "",
    ...r.steps.map((step) => String(step.status ?? "—").padEnd(5) + step.says),
    "",
    r.notifications.length === 1
      ? "One notification: " + r.notifications[0]
      : r.notifications.length + " notifications, expected one.",
    r.ok
      ? "Demo passed. Its handler, key and history are gone."
      : "Demo failed. Its handler, key and history are gone.",
    "",
    "Next, with your handler on port 3000:",
    "  " + r.next[0] + "   prints the key to verify with",
    ...r.next.slice(1, 4).map((line) => "  " + line),
    "For an agent in that project: " +
      r.next[4] +
      ", or --json on any command.",
  ].join("\n");

export const demo = Command.make(
  "demo",
  {},
  Effect.fn(function* () {
    yield* Console.error(
      "Local demo in a temporary directory: no account, project files or network.",
    );
    const report = yield* Demo.run(tmpdir());
    yield* show(Demo.Report, report, describe);
    if (!report.ok) process.exitCode = 1;
  }),
).pipe(
  Command.withDescription(
    "See a signed webhook fail, replay and notify once, on a local handler of its own",
  ),
);
