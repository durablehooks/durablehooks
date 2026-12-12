/** Exercise the real Alchemy plan and apply against in-memory state. Only
 * the two HTTP services are replaced. Nothing can reach the real accounts. */
import { expect, test } from "bun:test";
import * as GitHub from "@alchemy.run/github";
import * as Core from "@alchemy.run/test/Core";
import * as Provider from "alchemy/Provider";
import * as Alchemy from "alchemy";
import { Cause, Effect, Exit, Layer, Redacted } from "effect";
import { connectionApps, githubCredentials } from "../src/ConnectionApps.ts";
import { PolarOAuthProvider, type Send } from "../src/PolarOAuth.ts";

const fixture = () => {
  const written = new Map<string, string>();
  const calls: string[] = [];
  const secrets = Provider.succeed(GitHub.Secret, {
    reconcile: ({ news }) =>
      Effect.sync(() => {
        expect(news.environment).toBe("production");
        written.set(news.name, String(Redacted.value(news.value)));
        return { updatedAt: "2026-12-01T00:00:00Z" };
      }),
    read: ({ output }) => Effect.succeed(output),
    delete: ({ olds }) =>
      Effect.sync(() => {
        written.delete(olds.name);
      }),
    list: () => Effect.succeed([]),
  });
  const api = { fail: false, drift: false };
  const send: Send = async (url, init) => {
    const parsed = new URL(url);
    const sandbox = parsed.origin === "https://sandbox-api.polar.sh";
    if (!sandbox) expect(parsed.origin).toBe("https://api.polar.sh");
    const app = sandbox ? "polar-sandbox" : "polar";
    const headers = new Headers(init.headers);
    calls.push(init.method + " " + app);
    expect(init.redirect).toBe("manual");
    const client = {
      client_id: "id-" + app,
      redirect_uris: [
        "https://durablehooks.com/v1/connections/oauth/" + app + "/callback",
      ],
      token_endpoint_auth_method: "client_secret_post",
      scope: "webhooks:write",
    };
    if (init.method === "POST") {
      expect(parsed.pathname).toBe("/v1/oauth2/register");
      expect(headers.has("authorization")).toBe(false);
      const request: unknown = await new Response(init.body).json();
      expect(request).toEqual({
        client_name: sandbox ? "Durablehooks Sandbox" : "Durablehooks",
        client_uri: "https://durablehooks.com",
        redirect_uris: client.redirect_uris,
        scope: "webhooks:write",
        response_types: ["code"],
        grant_types: ["authorization_code"],
        default_sub_type: "organization",
        token_endpoint_auth_method: "client_secret_post",
      });
      return Response.json(
        {
          ...client,
          client_secret: "runtime-" + app,
          registration_access_token: "management-" + app,
        },
        { status: 201 },
      );
    }
    expect(init.method).toBe("GET");
    expect(parsed.pathname).toBe("/v1/oauth2/register/id-" + app);
    expect(headers.get("authorization")).toBe("Bearer management-" + app);
    if (api.fail) return new Response("management-private", { status: 404 });
    if (api.drift)
      return Response.json({
        ...client,
        redirect_uris: ["https://elsewhere.example"],
      });
    return Response.json(client);
  };
  const engine = {
    providers: Layer.merge(
      Layer.effect(GitHub.Providers, Provider.collection([GitHub.Secret])).pipe(
        Layer.provide(secrets),
      ),
      PolarOAuthProvider(send),
    ),
  };
  const stack = Core.scratchStack(engine, "connection-apps");
  const declaration = (github?: Redacted.Redacted<string>) =>
    connectionApps(github).pipe(Alchemy.RemovalPolicy.protect());
  return {
    api,
    written,
    calls,
    plan: () => Core.run(stack.plan(declaration()), engine),
    apply: (github?: Redacted.Redacted<string>) =>
      Core.run(Effect.exit(stack.deploy(declaration(github))), engine),
  };
};

test("plans without creating apps, registers each Polar once and keeps registration tokens out of CI", async () => {
  const f = fixture();
  await f.plan();
  expect(f.calls).toEqual([]);
  expect(f.written.size).toBe(0);
  const github = await Effect.runPromise(
    githubCredentials("github-id", "github-credential"),
  );
  const result = await f.apply(github);
  if (Exit.isFailure(result)) throw new Error(Cause.pretty(result.cause));
  expect(JSON.stringify(result)).not.toMatch(
    /runtime-|management-|github-credential/,
  );
  expect(f.written).toEqual(
    new Map([
      [
        "DURABLEHOOKS_CONNECTION_POLAR",
        JSON.stringify({ id: "id-polar", secret: "runtime-polar" }),
      ],
      [
        "DURABLEHOOKS_CONNECTION_POLAR_SANDBOX",
        JSON.stringify({
          id: "id-polar-sandbox",
          secret: "runtime-polar-sandbox",
        }),
      ],
      [
        "DURABLEHOOKS_CONNECTION_GITHUB",
        JSON.stringify({ id: "github-id", secret: "github-credential" }),
      ],
    ]),
  );
  const before = new Map(f.written);
  await f.plan();
  expect(f.calls.slice().sort()).toEqual(["POST polar", "POST polar-sandbox"]);
  expect(Exit.isSuccess(await f.apply())).toBe(true);
  expect(f.written).toEqual(before);
  expect(f.calls.slice().sort()).toEqual([
    "GET polar",
    "GET polar-sandbox",
    "POST polar",
    "POST polar-sandbox",
  ]);
});
test("a missing or changed registration stops the stack without leaking the provider reply or creating another client", async () => {
  const f = fixture();
  expect(Exit.isSuccess(await f.apply())).toBe(true);
  expect(f.written.has("DURABLEHOOKS_CONNECTION_GITHUB")).toBe(false);
  f.api.fail = true;
  const missing = await f.apply();
  if (Exit.isSuccess(missing)) throw new Error("accepted a missing client");
  expect(Cause.pretty(missing.cause)).not.toMatch(/management-|runtime-/);
  f.api.fail = false;
  f.api.drift = true;
  expect(Exit.isFailure(await f.apply())).toBe(true);
  expect(f.calls.filter((c) => c.startsWith("POST"))).toHaveLength(2);
});
test("a partial GitHub app is rejected before any registration", async () => {
  for (const [id, secret] of [
    ["id", ""],
    ["", "private"],
    ["id", "private bad"],
  ] as const) {
    const error = await Effect.runPromise(
      Effect.flip(githubCredentials(id, secret)),
    );
    expect(error.message).not.toContain("private");
  }
});
