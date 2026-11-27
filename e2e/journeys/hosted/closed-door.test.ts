/**
 * Someone with no credentials, or made-up ones, tries a deployed stack.
 *
 * The documented promise: a deployed stack requires sign-in (README,
 * "Against a deployed stack"), and every API endpoint is behind
 * authentication (docs/definition.md, milestone 3a). Ingest is the public
 * endpoint (docs/definition.md, "Ingest Worker"): it needs no credential,
 * and an address that names no environment is refused and stores nothing
 * (docs/definition.md, "Ingest address").
 *
 * Which endpoints there are is taken from `dh` itself, not from the
 * product's source: each command is pointed at one of Acme's receivers as
 * if it were the API, and the requests it makes are the routes. Each is
 * then asked of the real stack, without credentials and with made-up ones.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import * as Http from "../../support/Http.ts";
import { journey } from "../../support/Journey.ts";
import { HostedStack, OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";
import * as Owner from "../../support/Owner.ts";

const owner = Owner.once();

const Unauthorized = Schema.fromJsonString(
  Schema.Struct({
    _tag: Schema.Literal("Unauthorized"),
    message: Schema.String,
  }),
);

const Page = Schema.Struct({
  items: Schema.Array(Schema.Struct({ id: Schema.String })),
});

/** Every management command, with what it needs to reach the API. */
const commands = (environment: string, workspace: string) => [
  ["whoami"],
  ["workspaces", "list"],
  ["workspaces", "create", "Intruders"],
  ["environments", "list", "-w", workspace],
  ["environments", "create", "stolen", "-w", workspace],
  ["-e", environment, "requests", "list"],
  ["-e", environment, "requests", "get", "req_01M8F9MCJBW473FFFN7ETJA5S0"],
  ["-e", environment, "deliveries", "list"],
  ["-e", environment, "deliveries", "get", "dlv_01M8F9MCJBW473FFFN7ETJA5S0"],
  ["-e", environment, "routing"],
  ["-e", environment, "apply"],
  ["-e", environment, "keys", "list"],
  ["-e", environment, "keys", "create", "stolen"],
  ["-e", environment, "keys", "revoke", "key_01M8F9MCJBW473FFFN7ETJA5S0"],
];

const routingFile = `export default ${JSON.stringify({
  destinations: { app: { url: "http://localhost:9/hooks/app" } },
  connections: [{ source: "stripe", destination: "app" }],
})};\n`;

journey(
  "without credentials, every dh command is refused and says how to sign in",
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    const { environment, workspace } = yield* owner;
    const place = yield* environment("door");
    const stranger = yield* Dh.make({ local: yield* OpenStack });
    yield* stranger.write("durablehooks.config.ts", routingFile);
    const results = yield* Effect.forEach(
      commands(place.id, workspace.id),
      (command) =>
        Effect.map(
          stranger.run("--api-url", hosted.apiUrl, ...command),
          (result) => ({ command, result }),
        ),
      { concurrency: "unbounded" },
    );
    for (const { command, result } of results) {
      expect({ command, code: result.code, stdout: result.stdout }).toEqual({
        command,
        code: 1,
        stdout: "",
      });
      expect(result.stderr).toContain(
        "Sign in with `dh login`, or give a key with --api-key or DURABLEHOOKS_API_KEY.",
      );
    }
    // Nothing was made or changed for the stranger.
    const dh = yield* (yield* owner).cli({ environment: place });
    const workspaces = yield* dh.json(
      Schema.Array(Owner.Workspace),
      "workspaces",
      "list",
    );
    expect(workspaces.map((one) => one.name)).toEqual(["Personal"]);
    const environments = yield* dh.json(
      Schema.Array(Owner.Environment),
      "environments",
      "list",
    );
    expect(environments.map((one) => one.name)).not.toContain("stolen");
    expect((yield* dh.run("routing")).stdout).toContain(
      "No routing has been applied.",
    );
    expect((yield* dh.run("keys", "list")).stdout).toContain(
      "This environment has no API keys.",
    );
  }),
);

journey(
  "every API route dh uses answers 401 without credentials, with a made-up token, and with a made-up key",
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    const acme = yield* Acme;
    const { workspace, environment } = yield* owner;
    const production = yield* environment("routes");

    // The routes, as dh calls them: Acme stands in for the API.
    const receiver = yield* Names.receiver("api");
    const recorder = yield* Dh.make({ local: yield* OpenStack });
    yield* recorder.write("durablehooks.config.ts", routingFile);
    yield* Effect.forEach(
      commands(production.id, workspace.id),
      (command) =>
        recorder.run(
          "--api-url",
          acme.hook(receiver),
          "--api-key",
          "dh_recording",
          ...command,
        ),
      { concurrency: "unbounded", discard: true },
    );
    const seen = (yield* acme.received(receiver)).requests.map(
      ({ method, path, query }) =>
        `${method} ${path}${query === "" ? "" : `?${query}`}`,
    );
    const routes = [...new Set(seen)];
    // One route or more per command; the set is checked, not guessed.
    expect(routes.length).toBeGreaterThanOrEqual(commands("", "").length - 1);
    expect(routes.every((route) => /^[A-Z]+ \/v1\//.test(route))).toBe(true);

    const credentials = [
      {},
      { authorization: "Bearer not-a-session-anyone-was-given" },
      { authorization: "Bearer dh_not_a_key_anyone_was_given" },
    ];
    const asked = yield* Effect.forEach(
      credentials.flatMap((credential) =>
        routes.map((route) => ({ credential, route })),
      ),
      ({ credential, route }) => {
        const [method = "GET", path = ""] = route.split(" ");
        return Effect.map(
          Http.send(method as "GET", `${hosted.apiUrl}${path}`, {
            headers: credential,
            ...(method === "GET" || method === "DELETE"
              ? {}
              : { json: { name: "Intruders" } }),
          }),
          (answer) => ({ credential, route, answer }),
        );
      },
      { concurrency: "unbounded" },
    );
    for (const { credential, route, answer } of asked) {
      expect({ route, credential, status: answer.status }).toEqual({
        route,
        credential,
        status: 401,
      });
      const body = yield* Schema.decodeUnknownEffect(Unauthorized)(answer.text);
      expect(body.message).not.toBe("");
    }
  }),
);

journey(
  "ingest needs no credential, and an address that names no environment is refused with 404 and stores nothing",
  Effect.gen(function* () {
    const acme = yield* Acme;
    const hosted = yield* HostedStack;
    const { environment, ingest, cli } = yield* owner;
    const production = yield* environment("ingest");
    const dh = yield* cli({ environment: production });
    const before = yield* dh.json(Page, "requests", "list");
    expect(before.items).toEqual([]);

    const unknown = yield* acme.emit({
      to: `${hosted.ingestUrl}/in/${"z".repeat(12)}/stripe`,
      json: { guess: true },
    });
    expect(unknown.answers).toMatchObject([
      { status: 404, body: '{"error":"No environment has this address"}' },
    ]);
    // An environment's identifier is not its address.
    const byId = yield* acme.emit({
      to: `${hosted.ingestUrl}/in/${production.id}/stripe`,
      json: { guess: true },
    });
    expect(byId.answers).toMatchObject([{ status: 404 }]);
    expect(yield* dh.json(Page, "requests", "list")).toEqual(before);

    // The real address takes a webhook with no credential at all.
    const sent = yield* acme.emitStripe({ to: `${ingest(production)}/stripe` });
    expect(sent.answers).toMatchObject([{ status: 200 }]);
    const after = yield* dh.json(Page, "requests", "list");
    expect(after.items).toHaveLength(1);
  }),
);
