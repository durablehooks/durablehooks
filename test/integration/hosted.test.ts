/**
 * The stack run the way it is deployed: sign-in on. An account is created,
 * then a workspace, an environment and an API key, and a webhook is sent to
 * the environment's slug. Everyone else is refused.
 *
 * `dh login` is run as a person runs it, as a separate process, while the
 * test plays the browser over HTTP with a cookie jar of its own.
 *
 * It still runs in local simulators, and no Cloudflare account is touched.
 */
import {
  afterAll as afterAllBun,
  beforeAll as beforeAllBun,
  expect,
} from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Bun";
import { Api } from "@durablehooks/api/Api";
import {
  type Down,
  Outcome,
  principalHeader,
  Take,
  UpFrame,
} from "@durablehooks/api/Relay";
import { Responded } from "@durablehooks/delivery/domain/Attempt";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { local as localEnvironment } from "@durablehooks/kernel/EnvironmentId";
import { Effect, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import Stack from "../../alchemy.run.ts";
import * as RelaySocket from "./RelaySocket.ts";

// Ports of their own, so the suite can run while `bun run dev` is up.
process.env["DURABLEHOOKS_DEV_INGEST_PORT"] ??= "4500";
process.env["DURABLEHOOKS_DEV_API_PORT"] ??= "4501";
process.env["DURABLEHOOKS_DEV_WEB_PORT"] ??= "4502";
process.env["DURABLEHOOKS_DEV_ADMIN_PORT"] ??= "4503";
process.env["DURABLEHOOKS_AUTH"] = "true";
// Built as a deploy builds it, whatever the shell running the tests says.
process.env["DURABLEHOOKS_DEVTOOLS"] = "false";
// The newcomer signs in with `dh login` to an account that is in no
// workspace yet, whatever the other tests have given the owner.
process.env["DURABLEHOOKS_SIGNUP_ALLOWLIST"] =
  "Owner@Example.com, Newcomer@Example.com";
// The control plane is built as it is deployed, with an operator. Nobody
// here signs in to it: `admin.test.ts` does.
process.env["DURABLEHOOKS_OPERATORS"] = "operator@example.test";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  dev: true,
});

const stack = beforeAll(deploy(Stack));
afterAll(destroy(Stack));

const password = "correct horse battery staple";
const Token = Schema.Struct({ token: Schema.String });

/** Calls one of the sign-in system's own endpoints. */
const auth = (apiUrl: string, path: string, body: Record<string, string>) =>
  HttpClient.execute(
    HttpClientRequest.post(`${apiUrl}/api/auth${path}`).pipe(
      HttpClientRequest.setHeader("origin", apiUrl),
      HttpClientRequest.bodyJsonUnsafe(body),
    ),
  );

/** The API as someone holding this bearer token, or as nobody. */
const apiAs = (apiUrl: string, token?: string) =>
  HttpApiClient.make(Api, {
    baseUrl: apiUrl,
    ...(token === undefined
      ? {}
      : {
          transformClient: HttpClient.mapRequest(
            HttpClientRequest.bearerToken(token),
          ),
        }),
  });

/** Signs the owner in, creating the account the first time. */
const ownerToken = Effect.gen(function* () {
  const { apiUrl } = yield* stack;
  yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);
  yield* auth(apiUrl, "/sign-up/email", {
    name: "Owner",
    email: "owner@example.com",
    password,
  });
  const signedIn = yield* auth(apiUrl, "/sign-in/email", {
    email: "owner@example.com",
    password,
  });
  expect(signedIn.status).toBe(200);
  const { token } = yield* Schema.decodeUnknownEffect(Token)(
    yield* signedIn.json,
  );
  return token;
});

test(
  "sign-up is closed to addresses that are not on the allowlist",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);

    const refused = yield* auth(apiUrl, "/sign-up/email", {
      name: "Stranger",
      email: "stranger@example.com",
      password,
    });
    const signIn = yield* auth(apiUrl, "/sign-in/email", {
      email: "stranger@example.com",
      password,
    });

    expect(refused.status).toBe(403);
    expect(signIn.status).toBe(401);
  }),
  { timeout: 120_000 },
);

test(
  "without credentials every endpoint answers 401",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);
    const nobody = yield* apiAs(apiUrl);

    const refusals = yield* Effect.all([
      nobody.session.whoami().pipe(Effect.flip),
      nobody.workspaces.list().pipe(Effect.flip),
      nobody.requests
        .list({ params: { environmentId: localEnvironment }, query: {} })
        .pipe(Effect.flip),
      (yield* apiAs(apiUrl, "dh_not-a-real-secret")).session
        .whoami()
        .pipe(Effect.flip),
    ]);

    expect(refusals.map((refusal) => refusal._tag)).toEqual([
      "Unauthorized",
      "Unauthorized",
      "Unauthorized",
      "Unauthorized",
    ]);
  }),
  { timeout: 120_000 },
);

test(
  "an owner makes an environment, and webhooks reach it by its slug alone",
  Effect.gen(function* () {
    const { ingestUrl, apiUrl } = yield* stack;
    const owner = yield* apiAs(apiUrl, yield* ownerToken);
    const client = yield* HttpClient.HttpClient;

    const workspace = yield* owner.workspaces.create({
      payload: { name: "Acme" },
    });
    const environment = yield* owner.environments.create({
      params: { workspaceId: workspace.id },
      payload: { name: "production" },
    });

    const bySlug = yield* client.post(
      `${ingestUrl}/in/${environment.slug}/stripe`,
    );
    const byIdentifier = yield* client.post(
      `${ingestUrl}/in/${environment.id}/stripe`,
    );
    const byGuess = yield* client.post(`${ingestUrl}/in/aaaaaaaaaaaa/stripe`);
    const byLocal = yield* client.post(`${ingestUrl}/in/local/stripe`);
    const page = yield* owner.requests.list({
      params: { environmentId: environment.id },
      query: {},
    });

    expect((yield* owner.workspaces.list()).map((w) => w.id)).toContain(
      workspace.id,
    );
    expect(
      yield* owner.environments.list({ params: { workspaceId: workspace.id } }),
    ).toEqual([environment]);
    expect([
      bySlug.status,
      byIdentifier.status,
      byGuess.status,
      byLocal.status,
    ]).toEqual([200, 404, 404, 404]);
    expect(page.items.map((item) => item.path)).toEqual(["/stripe"]);
  }),
  { timeout: 120_000 },
);

test(
  "an API key works in its own environment, nowhere else, and not once revoked",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const owner = yield* apiAs(apiUrl, yield* ownerToken);
    const workspace = yield* owner.workspaces.create({
      payload: { name: "Keys" },
    });
    const [mine, other] = yield* Effect.all(
      ["production", "staging"].map((name) =>
        owner.environments.create({
          params: { workspaceId: workspace.id },
          payload: { name },
        }),
      ),
    );
    if (mine === undefined || other === undefined) {
      return yield* Effect.die(new Error("environments were not created"));
    }

    const issued = yield* owner.keys.issue({
      params: { environmentId: mine.id },
      payload: { name: "ci" },
    });
    const program = yield* apiAs(apiUrl, issued.secret);

    const who = yield* program.session.whoami();
    const own = yield* program.requests.list({
      params: { environmentId: mine.id },
      query: {},
    });
    const record = yield* program.environments.get({
      params: { environmentId: mine.id },
    });
    const elsewhere = yield* program.requests
      .list({ params: { environmentId: other.id }, query: {} })
      .pipe(Effect.flip);
    const managing = yield* program.keys
      .list({ params: { environmentId: mine.id } })
      .pipe(Effect.flip);

    yield* owner.keys.revoke({
      params: { environmentId: mine.id, keyId: issued.key.id },
    });
    const afterRevoke = yield* program.session.whoami().pipe(Effect.flip);

    expect(who).toMatchObject({ _tag: "KeyHolder", environmentId: mine.id });
    expect(own.items).toEqual([]);
    expect(record.slug).toBe(mine.slug);
    expect(elsewhere._tag).toBe("Forbidden");
    expect(managing._tag).toBe("Forbidden");
    expect(afterRevoke._tag).toBe("Unauthorized");
  }),
  { timeout: 120_000 },
);

/**
 * A stand-in for the local stack, with sign-in off, so `--local` and
 * `dh use local` can be seen going somewhere other than the hosted API.
 */
let localStack: ReturnType<typeof Bun.serve>;

beforeAllBun(() => {
  localStack = Bun.serve({
    port: 0,
    fetch: (request) =>
      new URL(request.url).pathname === "/v1/whoami"
        ? Response.json({ _tag: "Anyone" })
        : new Response("not here", { status: 404 }),
  });
});

afterAllBun(() => localStack.stop(true));

const cliMain = new URL("../../apps/cli/src/main.ts", import.meta.url).pathname;

/**
 * The environment `dh` runs in: its own config directory, the local stack
 * where the stand-in is, and none of the variables that would name an API,
 * a key or an environment.
 */
const cliEnvironment = (configDir: string) => {
  const {
    DURABLEHOOKS_API_URL: _url,
    DURABLEHOOKS_API_KEY: _key,
    DURABLEHOOKS_ENVIRONMENT: _environment,
    ...inherited
  } = process.env;
  return {
    ...inherited,
    DURABLEHOOKS_CONFIG_DIR: configDir,
    DURABLEHOOKS_DEV_API_PORT: String(localStack.port),
  };
};

interface Finished {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

const spawnDh = (configDir: string, args: ReadonlyArray<string>) =>
  Bun.spawn([process.execPath, cliMain, ...args], {
    env: cliEnvironment(configDir),
    stdout: "pipe",
    stderr: "pipe",
  });

/** Runs one `dh` command to the end. */
const dh = (configDir: string, ...args: ReadonlyArray<string>) =>
  Effect.promise(async (): Promise<Finished> => {
    const child = spawnDh(configDir, args);
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { code, stdout, stderr };
  });

/**
 * Starts `dh login --no-browser` and reads the code it prints. `finished`
 * is the rest of its run.
 */
const startLogin = (configDir: string, apiUrl: string) =>
  Effect.promise(async () => {
    const child = spawnDh(configDir, [
      "--api-url",
      apiUrl,
      "login",
      "--no-browser",
    ]);
    const reader = child.stderr.getReader();
    const decoder = new TextDecoder();
    let printed = "";
    let found: RegExpExecArray | null = null;
    while (found === null) {
      const { value, done } = await reader.read();
      if (done) {
        throw new Error(`dh login stopped before giving a code:\n${printed}`);
      }
      printed += decoder.decode(value);
      found = /\/device\?user_code=([A-Z0-9]+)/.exec(printed);
    }
    const userCode = found[1] ?? "";
    const finished = (async (): Promise<Finished> => {
      const readRest = async (): Promise<string> => {
        let rest = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) {
            return rest;
          }
          rest += decoder.decode(value);
        }
      };
      const [stdout, rest, code] = await Promise.all([
        new Response(child.stdout).text(),
        readRest(),
        child.exited,
      ]);
      return { code, stdout, stderr: printed + rest };
    })();
    return { printed, userCode, finished };
  });

/** A browser: requests to the API's origin, with the cookies it was given. */
const browser = (apiUrl: string) => {
  const cookies = new Map<string, string>();
  const send = (path: string, init: RequestInit = {}) =>
    Effect.promise(async () => {
      const headers = new Headers(init.headers);
      headers.set(
        "cookie",
        [...cookies].map(([key, value]) => `${key}=${value}`).join("; "),
      );
      if (init.body !== undefined) {
        headers.set("content-type", "application/json");
        headers.set("origin", apiUrl);
      }
      const response = await fetch(`${apiUrl}${path}`, { ...init, headers });
      for (const cookie of response.headers.getSetCookie()) {
        const [pair = ""] = cookie.split(";");
        const at = pair.indexOf("=");
        cookies.set(pair.slice(0, at), pair.slice(at + 1));
      }
      return {
        status: response.status,
        body: (await response.json()) as unknown,
      };
    });
  return {
    get: (path: string) => send(path),
    post: (path: string, body: object) =>
      send(path, { method: "POST", body: JSON.stringify(body) }),
  };
};

/** Signs the newcomer in, in a browser, creating the account the first time. */
const newcomerBrowser = Effect.gen(function* () {
  const { apiUrl } = yield* stack;
  yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);
  const page = browser(apiUrl);
  yield* page.post("/api/auth/sign-up/email", {
    name: "Newcomer",
    email: "newcomer@example.com",
    password,
  });
  const signedIn = yield* page.post("/api/auth/sign-in/email", {
    email: "newcomer@example.com",
    password,
  });
  expect(signedIn.status).toBe(200);
  return page;
});

const Stored = Schema.fromJsonString(
  Schema.Struct({
    current: Schema.optionalKey(Schema.String),
    sessions: Schema.Record(
      Schema.String,
      Schema.Struct({
        token: Schema.String,
        email: Schema.String,
        environment: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
);

const storedIn = (configDir: string) =>
  Effect.promise(() =>
    readFile(join(configDir, "credentials.json"), "utf8"),
  ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Stored)));

const WhoAmI = Schema.fromJsonString(
  Schema.Struct({
    _tag: Schema.String,
    apiUrl: Schema.String,
    environmentId: Schema.NullOr(Schema.String),
  }),
);
const whoami = Schema.decodeUnknownEffect(WhoAmI);

const temporaryConfig = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "durablehooks-cli-"))),
  (directory) =>
    Effect.promise(() => rm(directory, { recursive: true, force: true })),
);

test(
  "dh login signs in through the browser, and plain commands act on what it selected",
  Effect.gen(function* () {
    const { apiUrl, ingestUrl } = yield* stack;
    const configDir = yield* temporaryConfig;
    const page = yield* newcomerBrowser;
    const localUrl = `http://localhost:${localStack.port}`;

    // The CLI prints the page to open, with the code in it.
    const login = yield* startLogin(configDir, apiUrl);
    expect(login.printed).toContain(
      `${apiUrl}/device?user_code=${login.userCode}`,
    );
    const claimed = yield* page.get(
      `/api/auth/device?user_code=${login.userCode}`,
    );
    const approved = yield* page.post("/api/auth/device/approve", {
      userCode: login.userCode,
    });
    const loggedIn = yield* Effect.promise(() => login.finished);

    expect(claimed).toMatchObject({
      status: 200,
      body: { status: "pending", client_id: "durablehooks-cli" },
    });
    expect(approved.status).toBe(200);
    expect(loggedIn.code).toBe(0);
    expect(loggedIn.stdout).toContain(
      `Signed in to ${apiUrl} as newcomer@example.com.`,
    );
    expect(loggedIn.stdout).toContain(
      "Created the workspace Personal and its environment production.",
    );

    // The defaults were created on the server and selected here.
    const stored = yield* storedIn(configDir);
    const session = stored.sessions[apiUrl];
    if (session === undefined) {
      return yield* Effect.die(new Error("no session was stored"));
    }
    const newcomer = yield* apiAs(apiUrl, session.token);
    const [personal, ...otherWorkspaces] = yield* newcomer.workspaces.list();
    if (personal === undefined) {
      return yield* Effect.die(new Error("no workspace was created"));
    }
    const created = yield* newcomer.environments.list({
      params: { workspaceId: personal.id },
    });
    const [production] = created;
    expect(personal.name).toBe("Personal");
    expect(otherWorkspaces).toEqual([]);
    expect(created.map((environment) => environment.name)).toEqual([
      "production",
    ]);
    expect(stored.current).toBe(apiUrl);
    expect(session.environment).toBe(production?.id);
    // The address to post to is whole: the API said where ingest is.
    expect(loggedIn.stdout).toContain(
      `${ingestUrl}/in/${production?.slug}/<source>`,
    );

    // A plain command, with no flags and no variables, acts there.
    const who = yield* dh(configDir, "whoami", "--json");
    const issued = yield* dh(configDir, "keys", "create", "ci", "--json");
    const keys = yield* newcomer.keys.list({
      params: { environmentId: production?.id ?? localEnvironment },
    });
    expect(yield* whoami(who.stdout)).toEqual({
      _tag: "SignedInUser",
      apiUrl,
      environmentId: production?.id ?? null,
    });
    expect(issued.code).toBe(0);
    expect(issued.stderr).toBe(
      `In production (${production?.id}), at ${apiUrl}.\n`,
    );
    expect(JSON.parse(issued.stdout)).toMatchObject({
      key: { name: "ci", environmentId: production?.id },
    });
    expect(keys.map((key) => key.name)).toEqual(["ci"]);

    // --local goes to the local stack for one command only.
    const once = yield* dh(configDir, "--local", "whoami", "--json");
    const after = yield* dh(configDir, "whoami", "--json");
    expect(yield* whoami(once.stdout)).toEqual({
      _tag: "Anyone",
      apiUrl: localUrl,
      environmentId: localEnvironment,
    });
    expect((yield* whoami(after.stdout)).apiUrl).toBe(apiUrl);

    // A stack with sign-in off has nothing to sign in to.
    const offLogin = yield* dh(configDir, "--local", "login", "--no-browser");
    expect(offLogin.code).toBe(0);
    expect(offLogin.stdout).toContain("there is nothing to sign in to");

    // `dh use local` stays there, keeping the session to go back to.
    const toLocal = yield* dh(configDir, "use", "local");
    const there = yield* dh(configDir, "whoami", "--json");
    const back = yield* dh(configDir, "use", "production");
    const hostedAgain = yield* dh(configDir, "whoami", "--json");
    expect(toLocal.code).toBe(0);
    expect((yield* whoami(there.stdout)).apiUrl).toBe(localUrl);
    expect(back.code).toBe(0);
    expect(yield* whoami(hostedAgain.stdout)).toMatchObject({
      apiUrl,
      environmentId: production?.id ?? null,
    });

    // Signing out ends the session on the server too.
    const loggedOut = yield* dh(configDir, "logout");
    const refused = yield* newcomer.session.whoami().pipe(Effect.flip);
    const afterLogout = yield* dh(configDir, "whoami", "--json");
    expect(loggedOut.code).toBe(0);
    expect(loggedOut.stdout).toContain(`Signed out of ${apiUrl}.`);
    expect(refused._tag).toBe("Unauthorized");
    expect((yield* storedIn(configDir)).sessions).toEqual({});
    expect((yield* whoami(afterLogout.stdout)).apiUrl).toBe(localUrl);
  }).pipe(Effect.scoped),
  { timeout: 120_000 },
);

test(
  "dh login fails plainly when the sign-in is denied in the browser",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const configDir = yield* temporaryConfig;
    const page = yield* newcomerBrowser;

    const login = yield* startLogin(configDir, apiUrl);
    yield* page.get(`/api/auth/device?user_code=${login.userCode}`);
    const denied = yield* page.post("/api/auth/device/deny", {
      userCode: login.userCode,
    });
    const finished = yield* Effect.promise(() => login.finished);
    const stored = yield* Effect.promise(() =>
      readFile(join(configDir, "credentials.json"), "utf8").then(
        () => true,
        () => false,
      ),
    );

    expect(denied.status).toBe(200);
    expect(finished.code).toBe(1);
    expect(finished.stderr).toContain(
      "Sign-in was denied in the browser. Nothing was stored.",
    );
    expect(stored).toBe(false);

    // With no address given and none remembered, it asks for one.
    const unknown = yield* dh(configDir, "login", "--no-browser");
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain("--api-url https://");
  }).pipe(Effect.scoped),
  { timeout: 120_000 },
);

test(
  "the address dh login gives sends a person on to the dashboard, code and all",
  Effect.gen(function* () {
    const { apiUrl, webUrl } = yield* stack;
    yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);

    // Not followed, to see where it points.
    const sent = yield* Effect.promise(() =>
      fetch(`${apiUrl}/device?user_code=ABCD-EFGH`, { redirect: "manual" }),
    );
    const page = yield* HttpClient.get(`${apiUrl}/device?user_code=ABCD-EFGH`);

    expect(sent.status).toBe(302);
    expect(sent.headers.get("location")).toBe(
      `${webUrl}/app/device?user_code=ABCD-EFGH`,
    );
    // Followed, it is the dashboard's document, which cannot be framed and
    // connects to nothing but its own origin.
    expect(page.status).toBe(200);
    expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(page.headers["x-frame-options"]).toBe("DENY");
    expect(page.headers["content-security-policy"]).toContain(
      "frame-ancestors 'none'",
    );
    expect(page.headers["content-security-policy"]).toContain(
      "connect-src 'self'",
    );
    expect(yield* page.text).toContain('<div id="app"></div>');
  }),
  { timeout: 120_000 },
);

test(
  "with sign-in on and no address set, the API says where ingest is, to those who may ask",
  Effect.gen(function* () {
    const { apiUrl, webUrl, ingestUrl } = yield* stack;
    const token = yield* ownerToken;
    const owner = yield* apiAs(apiUrl, token);
    // The dashboard asks the same question on its own origin.
    const throughWeb = yield* apiAs(webUrl, token);

    const told = yield* owner.addresses.get();
    const toldThroughWeb = yield* throughWeb.addresses.get();
    const nobody = yield* (yield* apiAs(apiUrl)).addresses
      .get()
      .pipe(Effect.flip);

    // The stack is not assumed to be local: the address is the one Alchemy
    // gave the ingest Worker, which the stack passed on to the API Worker.
    expect(told.ingest).toBe(ingestUrl);
    expect(toldThroughWeb.ingest).toBe(ingestUrl);
    expect(nobody._tag).toBe("Unauthorized");
    // The document names no address: there is one source for it.
    const page = yield* HttpClient.get(`${webUrl}/app`);
    expect(yield* page.text).not.toContain("durablehooks-ingest");
  }),
  { timeout: 120_000 },
);

test(
  "the dashboard's origin signs a person in and carries their session to the API",
  Effect.gen(function* () {
    const { apiUrl, webUrl } = yield* stack;
    const asOwner = yield* apiAs(apiUrl, yield* ownerToken);
    const workspace = yield* asOwner.workspaces.create({
      payload: { name: "Members" },
    });
    const owner = { email: "owner@example.com", password };

    // As a browser on the dashboard sends it: to its own origin.
    const signIn = (origin: string) =>
      HttpClient.execute(
        HttpClientRequest.post(`${webUrl}/api/auth/sign-in/email`).pipe(
          HttpClientRequest.setHeader("origin", origin),
          HttpClientRequest.bodyJsonUnsafe(owner),
        ),
      );
    const signedIn = yield* signIn(webUrl);
    const fromElsewhere = yield* signIn("https://elsewhere.example");
    const cookie = Object.entries(signedIn.cookies.cookies)
      .map(([name, { value }]) => `${name}=${value}`)
      .join("; ");
    const get = (path: string, withCookie: boolean) =>
      HttpClient.execute(
        HttpClientRequest.get(`${webUrl}${path}`).pipe(
          withCookie
            ? HttpClientRequest.setHeader("cookie", cookie)
            : (request) => request,
        ),
      );
    const whoami = yield* get("/v1/whoami", true);
    const anonymous = yield* get("/v1/whoami", false);
    const members = yield* get(`/v1/workspaces/${workspace.id}/members`, true);

    expect(signedIn.status).toBe(200);
    expect(cookie).toContain("better-auth.session_token=");
    // A page on another origin cannot sign anyone in here.
    expect(fromElsewhere.status).toBe(403);
    expect(yield* whoami.json).toMatchObject({ _tag: "SignedInUser" });
    expect(anonymous.status).toBe(401);
    expect(members.status).toBe(200);
    expect(yield* members.json).toMatchObject([
      { name: "Owner", email: "owner@example.com", role: "owner" },
    ]);
  }),
  { timeout: 120_000 },
);

/** The relay's address for an environment, with a listener's query. */
const relayUrl = (apiUrl: string, environmentId: string, listener: string) =>
  `${apiUrl.replace(/^http/, "ws")}/v1/environments/${environmentId}/relay?${RelaySocket.query(listener, "desk")}`;

test(
  "the relay lets in a session and the environment's own key, and refuses everyone else before the object",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const token = yield* ownerToken;
    const owner = yield* apiAs(apiUrl, token);
    const workspace = yield* owner.workspaces.create({
      payload: { name: "Relay" },
    });
    const [mine, other] = yield* Effect.all(
      ["production", "staging"].map((name) =>
        owner.environments.create({
          params: { workspaceId: workspace.id },
          payload: { name },
        }),
      ),
    );
    if (mine === undefined || other === undefined) {
      return yield* Effect.die(new Error("environments were not created"));
    }
    const ownKey = yield* owner.keys.issue({
      params: { environmentId: mine.id },
      payload: { name: "listen" },
    });
    const otherKey = yield* owner.keys.issue({
      params: { environmentId: other.id },
      payload: { name: "elsewhere" },
    });
    const listener = yield* RelaySocket.newListener.pipe(
      Effect.provide(SecureRandom.layerWebCrypto),
    );
    const url = relayUrl(apiUrl, mine.id, listener);
    const bearer = (secret: string) => ({ authorization: `Bearer ${secret}` });
    const presence = owner.relay
      .presence({ params: { environmentId: mine.id } })
      .pipe(Effect.map((found) => found.listening));

    // Refused before the object is called, in the API's own shape: the
    // credential and access are checked before the upgrade is looked at,
    // so a plain request shows what an upgrade would be told.
    const plain = (headers: Record<string, string>) =>
      Effect.promise(async () => {
        const response = await fetch(
          `${apiUrl}/v1/environments/${mine.id}/relay`,
          { headers },
        );
        return {
          status: response.status,
          body: (await response.json()) as unknown,
        };
      });
    expect(yield* plain({})).toEqual({
      status: 401,
      body: { _tag: "Unauthorized", message: "Sign in, or send an API key." },
    });
    expect(yield* plain(bearer(otherKey.secret))).toEqual({
      status: 403,
      body: {
        _tag: "Forbidden",
        message: "You do not have access to this environment.",
      },
    });
    expect(yield* plain(bearer(token))).toMatchObject({ status: 426 });
    const nobody = yield* RelaySocket.open(url).pipe(Effect.flip);
    const stranger = yield* RelaySocket.open(url, {
      headers: bearer(otherKey.secret),
    }).pipe(Effect.flip);
    expect(nobody._tag).toBe("NotOpened");
    expect(stranger._tag).toBe("NotOpened");
    expect(yield* presence).toBeNull();

    // The environment's own key is welcomed, and is who is listening.
    const program = yield* RelaySocket.open(url, {
      headers: bearer(ownKey.secret),
    });
    expect((yield* program.nextFrame)._tag).toBe("Welcome");
    expect(yield* presence).toMatchObject({
      listener,
      principal: { _tag: "KeyHolder", keyId: ownKey.key.id },
      online: true,
    });
    yield* program.close();

    // A session is welcomed too, and a principal header the caller sends
    // is replaced by the one the API Worker sets.
    const forged = JSON.stringify({
      _tag: "KeyHolder",
      keyId: otherKey.key.id,
      environmentId: mine.id,
    });
    const person = yield* RelaySocket.open(url, {
      headers: { ...bearer(token), [principalHeader]: forged },
    });
    expect((yield* person.nextFrame)._tag).toBe("Welcome");
    expect(yield* presence).toMatchObject({
      listener,
      principal: { _tag: "SignedInUser" },
    });
  }).pipe(Effect.scoped),
  { timeout: 120_000 },
);

test(
  "with sign-in on, a webhook sent to an environment's slug goes down a key holder's relay socket and is settled",
  Effect.gen(function* () {
    const { apiUrl, ingestUrl } = yield* stack;
    const owner = yield* apiAs(apiUrl, yield* ownerToken);
    const workspace = yield* owner.workspaces.create({
      payload: { name: "Relay deliveries" },
    });
    const environment = yield* owner.environments.create({
      params: { workspaceId: workspace.id },
      payload: { name: "development" },
    });
    yield* owner.routing.apply({
      params: { environmentId: environment.id },
      payload: Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: {
          app: { url: "http://localhost:3000/webhooks", via: "listen" },
        },
        connections: [{ source: "stripe", destination: "app" }],
      }),
    });
    const key = yield* owner.keys.issue({
      params: { environmentId: environment.id },
      payload: { name: "laptop" },
    });
    const listener = yield* RelaySocket.newListener.pipe(
      Effect.provide(SecureRandom.layerWebCrypto),
    );
    const socket = yield* RelaySocket.open(
      relayUrl(apiUrl, environment.id, listener),
      { headers: { authorization: `Bearer ${key.secret}` } },
    );
    expect((yield* socket.nextFrame)._tag).toBe("Welcome");
    const encodeUp = Schema.encodeSync(UpFrame);

    const sent = yield* HttpClient.execute(
      HttpClientRequest.post(`${ingestUrl}/in/${environment.slug}/stripe`).pipe(
        HttpClientRequest.bodyText('{"live":false}', "application/json"),
      ),
    );
    expect(sent.status).toBe(200);
    expect((yield* socket.nextFrame)._tag).toBe("Waiting");
    yield* socket.send(encodeUp(new Take({})));
    const job: Down = yield* socket.nextFrame;
    if (job._tag !== "Job") {
      return yield* Effect.die(new Error(`expected a Job, got ${job._tag}`));
    }
    expect(new TextDecoder().decode(job.job.body)).toBe('{"live":false}');
    yield* socket.send(
      encodeUp(
        new Outcome({
          deliveryId: job.job.deliveryId,
          durationMillis: 7,
          outcome: new Responded({
            status: 204,
            contentType: null,
            bodyExcerpt: new Uint8Array(),
          }),
        }),
      ),
    );

    expect(yield* socket.nextFrame).toMatchObject({
      _tag: "Settled",
      deliveryId: job.job.deliveryId,
      status: "delivered",
    });
    const detail = yield* owner.deliveries.get({
      params: {
        environmentId: environment.id,
        deliveryId: job.job.deliveryId,
      },
    });
    expect(detail.delivery.status).toBe("delivered");
    expect(detail.attempts).toHaveLength(1);
  }).pipe(Effect.scoped),
  { timeout: 120_000 },
);
