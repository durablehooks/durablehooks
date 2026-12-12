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
    r.ok
      ? "Demo passed. One notification, no duplicates."
      : "Demo failed. Expected one notification and the four responses above.",
    "",
    "Try it with your own handler on port 3000",
    "  " + r.next[0],
    "  # Start your app with the DURABLEHOOKS_SIGNING_SECRET export from dh dev.",
    ...r.next.slice(1, 4).map((line) => "  " + line),
    "",
    "For a coding agent, run " + r.next[4] + " in the same project.",
  ].join("\n");

export const demo = Command.make(
  "demo",
  {},
  Effect.fn(function* () {
    yield* Console.error(
      "Local demo · Temporary handler and signing key · No account needed",
    );
    const report = yield* Demo.run(tmpdir());
    yield* show(Demo.Report, report, describe);
    if (!report.ok) process.exitCode = 1;
  }),
).pipe(
  Command.withDescription(
    "Try a signed webhook, failure and replay on a temporary local handler",
  ),
);
