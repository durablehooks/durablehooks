/** Keep stack output and Acme records together for a failed journey on either runner. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { Acme } from "./Acme.ts";
import * as Instances from "./Instances.ts";
import { HostedStack, OpenStack } from "./LocalStack.ts";
import { RunDirectory } from "./RunDirectory.ts";

/**
 * Probe the same endpoints used at startup before the outer runner stops
 * them. Only fixed service names and status codes go into the CI job log.
 * Neither stack output nor response bodies, headers or errors are safe.
 */
export const stackStatus = (
  instances: Pick<Instances.Instances, "acme" | "open" | "hosted">,
) => {
  const status = (url: string) =>
    HttpClient.get(url).pipe(
      Effect.timeout("2 seconds"),
      Effect.map((response) => response.status),
      Effect.orElseSucceed(() => "unreachable"),
    );
  const probe = (stack: Instances.Instances["open"], signIn: boolean) => {
    const urls = Instances.attachedStack(stack, signIn);
    return Effect.all(
      {
        api: status(urls.apiUrl + (signIn ? "/api/auth/ok" : "/v1/whoami")),
        ingest: status(urls.ingestUrl + "/"),
        web: status(urls.webUrl + "/app"),
        admin: status(urls.adminUrl + "/"),
      },
      { concurrency: "unbounded" },
    );
  };
  return Effect.all(
    {
      acme: status(instances.acme.url + "/health"),
      open: probe(instances.open, false),
      hosted:
        instances.hosted === null
          ? Effect.succeed(null)
          : probe(instances.hosted, true),
    },
    { concurrency: "unbounded" },
  ).pipe(
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    Effect.provide(FetchHttpClient.layer),
  );
};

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
