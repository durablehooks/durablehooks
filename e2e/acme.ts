#!/usr/bin/env bun
/**
 * Acme: the outside world Durablehooks talks to, in one small server.
 *
 * Acme plays both outside parties. As a provider it sends webhooks to an
 * ingest address (`POST /emit`, `/emit/stripe`, `/emit/github`). As the
 * customer platform it receives deliveries at `/hooks/<name>`, records each
 * one exactly, and answers as it was scripted to. State is in memory.
 *
 *   bun e2e/acme.ts               # listens on 3000
 *   bun e2e/acme.ts --port 3100
 *
 * The end-to-end tests start it the same way, on a free port, and drive it
 * through `e2e/support/AcmeClient.ts`. It imports nothing from Durablehooks.
 */
import { BunHttpServer, BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, Layer } from "effect";
import { Command, Flag } from "effect/cli";
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http";
import { githubSecret, stripeSecret } from "./acme/Providers.ts";
import { routes } from "./acme/Server.ts";

const cheatSheet = (url: string) =>
  [
    `Acme listening on ${url}`,
    "",
    "Receive: deliveries to a receiver are recorded and answered 200.",
    `  destination url     ${url}/hooks/<name>`,
    `  what arrived        curl ${url}/receivers/<name>/received`,
    `  wait for 2          curl '${url}/receivers/<name>/received?wait=2&timeout=30000'`,
    `  answer 500          curl -X PUT ${url}/receivers/<name>/behavior -d '{"status":500}'`,
    `  fail twice, then ok curl -X PUT ${url}/receivers/<name>/behavior -d '{"failFirst":2}'`,
    `  slow, hang, drop    -d '{"delayMs":2000}'  -d '{"hang":true}'  -d '{"drop":true}'`,
    "",
    "Send: Acme posts to the address you give and shows the answer.",
    `  curl ${url}/emit -d '{"to":"http://localhost:4400/in/local/stripe","json":{"hello":"world"}}'`,
    `  curl ${url}/emit/stripe -d '{"to":"http://localhost:4400/in/local/stripe"}'`,
    `  curl ${url}/emit/github -d '{"to":"http://localhost:4400/in/local/github","event":"push"}'`,
    `  options: method, headers, text, base64, size (bytes), count, concurrency`,
    "",
    `Signing secrets: Stripe ${stripeSecret}, GitHub ${githubSecret}`,
    `Start over: curl -X POST ${url}/reset`,
    "",
  ].join("\n");

const announce = Layer.effectDiscard(
  Effect.gen(function* () {
    const server = yield* HttpServer.HttpServer;
    const port =
      server.address._tag === "UnixPathAddress" ? 0 : server.address.port;
    yield* Console.log(cheatSheet(`http://localhost:${port}`));
  }),
);

const acme = Command.make(
  "acme",
  {
    port: Flag.Int("port").pipe(
      Flag.withDescription("The port to listen on; 0 picks a free one"),
      Flag.withDefault(3000),
    ),
  },
  ({ port }) =>
    Layer.launch(
      Layer.mergeAll(
        HttpRouter.serve(routes, {
          disableLogger: true,
          disableListenLog: true,
        }),
        announce,
      ).pipe(Layer.provide(BunHttpServer.layer({ port }))),
    ),
).pipe(Command.withDescription("Acme: sends webhooks and receives deliveries"));

acme.pipe(
  Command.run({ version: "0.0.0" }),
  Effect.provide([BunServices.layer, FetchHttpClient.layer]),
  BunRuntime.runMain,
);
