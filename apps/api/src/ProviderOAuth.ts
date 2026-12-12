/**
 * A short-lived handoff from dh, MCP or the dashboard to a signed-in browser.
 * An encrypted intent is safe to carry across the redirect without exposing a
 * destination URL. Only the browser cookie carries the PKCE verifier. Neither
 * the OAuth grant nor any refresh token is written to the tenant database.
 */
import {
  Intent,
  OAuthApp,
  SetupError,
  appOf,
  providers,
} from "@durablehooks/api/Providers";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { Principal } from "@durablehooks/tenancy/domain/Principal";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { Clock, Config, Effect, Option, Redacted, Schema } from "effect";
import { Base64Url } from "effect/encoding";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

const Credentials = Schema.Struct({
  id: Schema.NonEmptyString,
  secret: Schema.RedactedFromValue(Schema.NonEmptyString),
});
const Apps = Schema.Struct({
  github: Schema.optionalKey(Credentials),
  polar: Schema.optionalKey(Credentials),
  "polar-sandbox": Schema.optionalKey(Credentials),
});
type Apps = typeof Apps.Type;
export const settings = Effect.gen(function* () {
  const simulator = Option.getOrUndefined(
    yield* Config.option(Config.String("DURABLEHOOKS_CONNECTION_SIMULATOR")),
  );
  const read = (name: string) =>
    Config.option(Config.Redacted(name)).pipe(
      Effect.map(Option.match({ onNone: () => "", onSome: Redacted.value })),
    );
  const value = yield* read("DURABLEHOOKS_CONNECTION_OAUTH");
  const managed = {
    github: yield* read("DURABLEHOOKS_CONNECTION_GITHUB"),
    polar: yield* read("DURABLEHOOKS_CONNECTION_POLAR"),
    "polar-sandbox": yield* read("DURABLEHOOKS_CONNECTION_POLAR_SANDBOX"),
  };
  if (simulator && (value || Object.values(managed).some(Boolean)))
    return yield* Effect.die(
      "Never use deployed OAuth credentials with a simulator.",
    );
  const invalid = () =>
    Effect.die(new Error("Invalid connection OAuth configuration"));
  const fake = (id: string) => ({ id, secret: Redacted.make("test-only") });
  const apps: Apps = simulator
    ? { github: fake("github"), "polar-sandbox": fake("polar-sandbox") }
    : value
      ? yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Apps))(
          value,
        ).pipe(Effect.catch(invalid))
      : {};
  // Keep the single JSON setting for self-hosted clients. An explicitly
  // configured client takes precedence over a managed default.
  const configured = { ...apps };
  for (const app of OAuthApp.literals) {
    if (!configured[app] && managed[app])
      configured[app] = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Credentials),
      )(managed[app]).pipe(Effect.catch(invalid));
  }
  return { apps: configured, simulator };
});

const lifetime = 600;
const bytes = new TextEncoder();
const expired = () =>
  new SetupError({
    message:
      "Approval expired or belongs to another browser. Start a new connection.",
  });
const random = () =>
  Base64Url.encode(crypto.getRandomValues(new Uint8Array(32)));
const hash = async (text: string) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.encode(text)));
const Ticket = Schema.Struct({
  environmentId: EnvironmentId,
  input: Intent,
  owner: Schema.NullOr(UserId),
  expires: Schema.Number,
});
const Session = Schema.Struct({
  ...Ticket.fields,
  user: UserId,
  state: Schema.String,
  verifier: Schema.String,
});
type Client = {
  app: OAuthApp;
  id: string;
  secret: Redacted.Redacted<string>;
  callback: string;
  authorization: string;
  token: string;
  scope: string;
  secure: boolean;
};
export const client = (
  config: Effect.Success<typeof settings>,
  web: string,
  app: OAuthApp,
): Client | undefined => {
  const credentials = config.apps[app];
  if (!credentials || (!web.startsWith("https://") && !config.simulator))
    return undefined;
  const github = app === "github";
  const sandbox = app === "polar-sandbox";
  const auth = github
    ? "https://github.com"
    : sandbox
      ? "https://sandbox.polar.sh"
      : "https://polar.sh";
  const api = github
    ? auth
    : sandbox
      ? "https://sandbox-api.polar.sh"
      : "https://api.polar.sh";
  return {
    ...credentials,
    app,
    secure: !config.simulator,
    callback: web + "/v1/connections/oauth/" + app + "/callback",
    authorization:
      (config.simulator ?? auth) +
      (github ? "/login/oauth/authorize" : "/oauth2/authorize"),
    token:
      (config.simulator ?? api) +
      (github ? "/login/oauth/access_token" : "/v1/oauth2/token"),
    scope: github ? "write:repo_hook" : "webhooks:write",
  };
};

// Domain-separate browser cookies from links, stages and registered clients.
const key = async (c: Client, purpose: string) =>
  crypto.subtle.importKey(
    "raw",
    await hash(
      JSON.stringify([
        "dh-oauth-v1",
        purpose,
        c.callback,
        c.id,
        Redacted.value(c.secret),
      ]),
    ),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
const seal = (c: Client, purpose: string, body: unknown) =>
  Effect.tryPromise({
    try: async () => {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const encrypted = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        await key(c, purpose),
        bytes.encode(JSON.stringify(body)),
      );
      return Base64Url.encode(
        new Uint8Array([...iv, ...new Uint8Array(encrypted)]),
      );
    },
    catch: expired,
  });
const open = Effect.fn("ProviderOAuth.open")(function* (
  c: Client,
  purpose: string,
  value: string,
) {
  const data = yield* Effect.fromResult(Base64Url.decode(value)).pipe(
    Effect.mapError(expired),
  );
  return yield* Effect.tryPromise({
    try: async () =>
      new TextDecoder().decode(
        await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: data.slice(0, 12) },
          await key(c, purpose),
          data.slice(12),
        ),
      ),
    catch: expired,
  });
});
export const approval = Effect.fn("ProviderOAuth.approval")(function* (
  c: Client,
  environmentId: EnvironmentId,
  { via: _requestedSender, ...input }: Intent,
  who: Principal,
  destination: { readonly url: string; readonly via?: "listen" },
) {
  // Snapshot both halves of the preview. An omitted sender means cloud
  // dispatch, even if the caller asked to listen on an existing destination.
  const ticket = yield* seal(c, "link", {
    environmentId,
    input: {
      ...input,
      url: destination.url,
      ...(destination.via ? { via: destination.via } : {}),
    },
    owner: who._tag === "SignedInUser" ? who.userId : null,
    expires: (yield* Clock.currentTimeMillis) + lifetime * 1000,
  });
  if (ticket.length > 3150)
    return yield* new SetupError({
      message:
        "The setup link is too long. Shorten the destination URL or select fewer events.",
    });
  return {
    url: new URL("start?ticket=" + ticket, c.callback).href,
    expiresInSeconds: lifetime,
  };
});
// Each tab owns a separate verifier, even for two approvals of the same app.
const cookie = (c: Client, state: string) =>
  (c.secure ? "__Host-" : "") + "dh-oauth-" + c.app + "-" + state;
const headers = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "x-frame-options": "DENY",
};
const withCookie = (c: Client, state: string, value: string) =>
  HttpServerResponse.setCookieUnsafe(cookie(c, state), value, {
    httpOnly: true,
    sameSite: "lax",
    secure: c.secure,
    path: "/",
    maxAge: value ? "10 minutes" : "0 seconds",
  });
const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
// Consent pages have no script, analytics or third-party resources.
const page = (title: string, content: string, status = 200) =>
  HttpServerResponse.text(
    `<!doctype html><meta name="viewport" content="width=device-width"><title>${escape(title)} · Durablehooks</title>
  <style>body{font:1rem/1.6 system-ui;color:#202020}main{margin:10vh auto;padding:1.5rem;max-width:30rem;overflow-wrap:anywhere}h1{font-size:1.5rem}dt{font-weight:600}dd{margin:0 0 1rem}a{display:inline-block;padding:.5rem 1rem;border-radius:.5rem;background:#181818;color:white;text-decoration:none}</style>
  <main>Durablehooks<h1>${escape(title)}</h1>${content}</main>`,
    { status, headers, contentType: "text/html; charset=utf-8" },
  );
export const failure = (message: string, back = "/app") =>
  page(
    "Connection incomplete",
    `<p>${escape(message)}</p><a href="${escape(back)}">Return to Durablehooks</a>`,
    400,
  );
export const begin = Effect.fn("ProviderOAuth.begin")(function* (
  c: Client,
  who: Principal,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const ticket =
    new URL(request.url, c.callback).searchParams.get("ticket") ?? "";
  const data = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Ticket))(
    yield* open(c, "link", ticket),
  ).pipe(Effect.mapError(expired));
  if (
    who._tag !== "SignedInUser" ||
    (data.owner !== null && who.userId !== data.owner) ||
    data.expires <= (yield* Clock.currentTimeMillis) ||
    appOf(data.input) !== c.app
  )
    return yield* expired();
  const verifier = random(),
    state = random();
  const challenge = Base64Url.encode(
    yield* Effect.promise(() => hash(verifier)),
  );
  const session = yield* seal(c, "browser", {
    ...data,
    user: who.userId,
    state,
    verifier,
  });
  const query = new URLSearchParams({
    client_id: c.id,
    response_type: "code",
    redirect_uri: c.callback,
    scope: c.scope,
    ...(c.app === "github" ? {} : { sub_type: "organization" }),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  const url = c.authorization + "?" + query.toString();
  const { input } = data;
  // A key may ask a human to connect. Show where their events will go
  // before the external consent screen, even if the provider remembers them.
  const response =
    data.owner === null
      ? page(
          "Review connection",
          `<p>An API key requested this connection. Check where events will go before you approve.</p>
        <dl><dt>Environment</dt><dd>${escape(data.environmentId)}</dd>
        <dt>${escape(input.repository ?? c.app)} → ${escape(input.source)}</dt>
        <dd>${escape((input.events ?? providers[input.provider].defaults).join(", "))}</dd>
        <dt>Destination · ${escape(input.destination)}${input.via ? " via dh listen" : ""}</dt>
        <dd><bdi>${escape(input.url ?? input.destination)}</bdi></dd></dl>
        <a href="${escape(url)}">Continue to ${providers[input.provider].title}</a>`,
        )
      : HttpServerResponse.redirect(url, { headers });
  return {
    environmentId: data.environmentId,
    response: response.pipe(withCookie(c, state, session)),
  };
});
export const callback = Effect.fn("ProviderOAuth.callback")(function* (
  c: Client,
  who: Principal,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const params = new URL(request.url, c.callback).searchParams;
  const state = params.get("state");
  if (!state) return yield* expired();
  const session = yield* Schema.decodeUnknownEffect(
    Schema.fromJsonString(Session),
  )(yield* open(c, "browser", request.cookies[cookie(c, state)] ?? "")).pipe(
    Effect.mapError(expired),
  );
  if (
    who._tag !== "SignedInUser" ||
    session.user !== who.userId ||
    session.expires <= (yield* Clock.currentTimeMillis) ||
    state !== session.state ||
    appOf(session.input) !== c.app
  )
    return yield* expired();
  const code = params.get("code");
  return {
    state: session.state,
    environmentId: session.environmentId,
    input: session.input,
    grant:
      code && !params.has("error")
        ? {
            code: Redacted.make(code),
            verifier: Redacted.make(session.verifier),
          }
        : null,
  };
});
export const finish = (c: Client, state: string, url: string) =>
  HttpServerResponse.redirect(url, { headers, status: 303 }).pipe(
    withCookie(c, state, ""),
  );
export const refused = (
  c: Client,
  state: string,
  message: string,
  back: string,
) => failure(message, back).pipe(withCookie(c, state, ""));

const Token = Schema.Struct({
  access_token: Schema.RedactedFromValue(Schema.NonEmptyString),
  scope: Schema.String,
});
export const exchange = Effect.fn("ProviderOAuth.exchange")(
  function* (
    c: Client,
    grant: {
      code: Redacted.Redacted<string>;
      verifier: Redacted.Redacted<string>;
    },
  ) {
    const response = yield* HttpClient.execute(
      HttpClientRequest.post(c.token).pipe(
        HttpClientRequest.setHeader("accept", "application/json"),
        HttpClientRequest.bodyUrlParams({
          grant_type: "authorization_code",
          client_id: c.id,
          client_secret: Redacted.value(c.secret),
          redirect_uri: c.callback,
          code: Redacted.value(grant.code),
          code_verifier: Redacted.value(grant.verifier),
        }),
      ),
    );
    if (response.status !== 200) return yield* expired();
    const token = yield* Schema.decodeUnknownEffect(Token)(
      yield* response.json,
    );
    if (!token.scope.split(/[ ,]+/).includes(c.scope)) return yield* expired();
    return token.access_token;
  },
  Effect.scoped,
  Effect.timeout("15 seconds"),
  Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
  Effect.withTracerEnabled(false),
  Effect.mapError(
    () =>
      new SetupError({
        message:
          "Provider authorization failed or webhook permission was missing. No route was created. Start again.",
      }),
  ),
);
