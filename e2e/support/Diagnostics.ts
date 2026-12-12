/** Keep stack output and Acme records together for a failed journey on either runner. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { Acme } from "./Acme.ts";
import { HostedStack, OpenStack } from "./LocalStack.ts";
import { RunDirectory } from "./RunDirectory.ts";

const indent = (text: string) =>
  text
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");

/** What explains a failed journey: the stacks' output and Acme's records. */
export const diagnostics = Effect.gen(function* () {
  const open = yield* OpenStack;
  const hosted = yield* HostedStack;
  const acme = yield* Acme;
  const recorded = yield* acme.everything.pipe(
    Effect.map((all) =>
      JSON.stringify(
        all.receivers.map((receiver) => ({
          ...receiver,
          requests: receiver.requests.map(({ bodyBase64, ...request }) => ({
            ...request,
            body: Buffer.from(bodyBase64, "base64")
              .toString("utf8")
              .slice(0, 400),
          })),
        })),
        null,
        2,
      ),
    ),
    Effect.orElseSucceed(() => "(Acme did not answer)"),
  );
  const run = yield* RunDirectory;
  yield* run.keep;
  const file = join(yield* run.directory("failure"), "details.txt");
  const details = [
    `--- sign-in off stack ${open.name}, last lines:`,
    indent(yield* open.tail(200)),
    `--- sign-in on stack ${hosted.name}, last lines:`,
    indent(yield* hosted.tail(200)),
    "--- what Acme's receivers were sent:",
    indent(recorded),
    `--- logs: ${run.path}`,
  ].join("\n");
  yield* Effect.sync(() => writeFileSync(file, details));
  return `what the stacks logged and what Acme was sent: ${file}`;
});
