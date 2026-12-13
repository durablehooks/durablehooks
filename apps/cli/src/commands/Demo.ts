/** `dh demo`: the local loop on a handler of its own, before a person
 * points `dh dev` at theirs. What it does and keeps apart is `Demo.ts`'s;
 * this module says it. The demo's delivery IDs are only in `--json`: its
 * history is gone when it ends, so `dh inspect` could not find them. */
import { tmpdir } from "node:os";
import { Console, Effect } from "effect";
import { Command } from "effect/cli";
import * as Demo from "../Demo.ts";
import { show } from "../Dh.ts";

const describe = (r: Demo.Report, installed: boolean) => {
  const [select, ...rest] = r.next;
  const agent = rest.at(-1);
  return [
    "Polar " + r.event + " → demo handler " + r.handler,
    "",
    ...r.steps.map((step) => String(step.status ?? "—").padEnd(5) + step.says),
    "",
    r.ok
      ? "Demo passed. One notification, no duplicates."
      : "Demo failed. Expected one notification and the four responses above.",
    "",
    "Try it with your own handler on port 3000",
    ...(installed ? [] : ["  " + Demo.install]),
    "  " + select,
    "  # Start your app with the DURABLEHOOKS_SIGNING_SECRET export from dh dev.",
    ...rest.slice(0, -1).map((line) => "  " + line),
    "A failed send names the replay to run once the handler is fixed.",
    "",
    "For a coding agent, run " + agent + " in the same project.",
  ].join("\n");
};

export const demo = Command.make(
  "demo",
  {},
  Effect.fn(function* () {
    yield* Console.error(
      "Local demo · Temporary handler and signing key · No account needed",
    );
    const report = yield* Demo.run(tmpdir());
    // npx leaves no dh on the PATH, so its next steps start by installing.
    const installed = !Demo.fromNpx(process.env, process.argv[1]);
    yield* show(Demo.Report, report, (r) => describe(r, installed));
    if (!report.ok) process.exitCode = 1;
  }),
).pipe(
  Command.withDescription(
    "Try a signed webhook, failure and replay on a temporary local handler",
  ),
);
