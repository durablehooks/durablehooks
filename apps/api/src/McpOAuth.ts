/** OAuth for a single MCP resource. Public clients use exact registered
 * redirects, S256 and rotating refresh tokens. The bearer credential never
 * becomes a Better Auth session or works on the tenant API. */
import * as Grants from "@durablehooks/d1/McpGrants";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Access } from "@durablehooks/tenancy/application/Access";
import { ClientLimits } from "@durablehooks/tenancy/application/ClientLimits";
import { Workspaces } from "@durablehooks/tenancy/application/Workspaces";
import { SignedInUser } from "@durablehooks/tenancy/domain/Principal";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { RuntimeContext } from "alchemy";
import {
  ByteSize,
  Clock,
  DateTime,
  Duration,
  Effect,
  Option,
  Schema,
} from "effect";
import { Base64Url } from "effect/encoding";
import {
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse as Response,
  UrlParams,
} from "effect/http";
import { clientAddress } from "./ClientAddress.ts";
import { escape, page } from "./McpPage.ts";
import { scopes } from "./McpScopes.ts";
import type * as Principals from "./Principals.ts";

export type Grant = Grants.Grant;
export class McpUnauthorized extends Schema.TaggedError<McpUnauthorized>()(
  "McpUnauthorized",
  {},
) {}

const random = () =>
  Base64Url.encode(crypto.getRandomValues(new Uint8Array(32)));
const digest = (value: string) =>
  Effect.promise(async () =>
    Base64Url.encode(
      new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
      ),
    ),
  );
const opaque = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/));
export const authenticate = Effect.fn("McpOAuth.authenticate")(function* (
  token: string,
  resource: string,
) {
  if (!Schema.is(opaque)(token)) return yield* new McpUnauthorized();
  const grant = yield* Grants.find({ access: yield* digest(token) }, resource);
  if (!grant) return yield* new McpUnauthorized();
  return grant;
});
export const active = Effect.fn("McpOAuth.active")(function* (
  id: string,
  resource: string,
) {
  const grant = yield* Grants.find({ id }, resource);
  if (!grant) return yield* new McpUnauthorized();
  return grant;
});

const headers = {
  "cache-control": "private, no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};
const json = (body: unknown, status = 200) =>
  Response.jsonUnsafe(body, { status, headers });
const invalid = (error = "invalid_request", status = 400) =>
  json({ error }, status);
const unavailable = () =>
  Effect.succeed(invalid("temporarily_unavailable", 503));
const read = "webhooks:read";
const supported = Object.keys(scopes);
const day = 86_400_000;
const durations = { hour: 3_600_000, day, month: 30 * day };

const callback = Schema.NonEmptyString.check(
  Schema.isMaxLength(2048),
  Schema.makeFilter((value) => {
    if (!URL.canParse(value) || /[\s#\\]/.test(value)) return false;
    const url = new URL(value);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    return (
      (url.protocol === "https:" || (local && url.protocol === "http:")) &&
      !url.username &&
      !url.password &&
      (local || /^[a-z0-9.-]+$/i.test(url.hostname)) &&
      !["code", "state", "iss", "error"].some((key) =>
        url.searchParams.has(key),
      )
    );
  }),
);
const Registration = Schema.Struct({
  client_name: Schema.optionalKey(
    Schema.NonEmptyString.check(
      Schema.isMaxLength(100),
      Schema.isPattern(/^[^\p{Cc}\p{Cf}]+$/u),
    ),
  ),
  redirect_uris: Schema.Array(callback).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(10),
  ),
  token_endpoint_auth_method: Schema.optionalKey(Schema.Literal("none")),
});
const Authorization = Schema.Struct({
  response_type: Schema.Literal("code"),
  client_id: opaque,
  redirect_uri: callback,
  state: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2048))),
  code_challenge: opaque,
  code_challenge_method: Schema.Literal("S256"),
  scope: Schema.optionalKey(Schema.String),
  resource: Schema.optionalKey(Schema.String),
});
const Consent = Schema.Struct({
  environmentId: EnvironmentId,
  duration: Schema.Literals(["hour", "day", "month"]),
  decision: Schema.Literal("allow"),
});
const common = {
  client_id: opaque,
  resource: Schema.optionalKey(Schema.String),
};
const Token = Schema.Union([
  Schema.Struct({
    ...common,
    grant_type: Schema.Literal("authorization_code"),
    code: opaque,
    redirect_uri: callback,
    code_verifier: Schema.String.check(
      Schema.isPattern(/^[a-zA-Z0-9._~-]{43,128}$/),
    ),
  }),
  Schema.Struct({
    ...common,
    grant_type: Schema.Literal("refresh_token"),
    refresh_token: Schema.String.check(
      Schema.isPattern(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
    ),
  }),
]);
const Revoke = Schema.Struct({
  client_id: opaque,
  token: Schema.NonEmptyString,
});
const form = (request: HttpServerRequest.HttpServerRequest) =>
  request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() ===
  "application/x-www-form-urlencoded"
    ? request.urlParamsBody.pipe(Effect.map(UrlParams.toRecord), Effect.option)
    : Effect.succeed(Option.none<Record<string, string>>());

const register = Effect.fn("McpOAuth.register")(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const address = clientAddress(request.headers["cf-connecting-ip"]);
  if (
    Option.isSome(address) &&
    !(yield* (yield* ClientLimits).take(
      "mcp-register:" + address.value,
      yield* DateTime.now,
      { window: Duration.hours(1), max: 60 },
    ))
  )
    return invalid("temporarily_unavailable", 429);
  if (
    request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !==
    "application/json"
  )
    return invalid();
  const input = yield* HttpServerRequest.schemaBodyJson(Registration).pipe(
    Effect.option,
  );
  if (Option.isNone(input)) return invalid("invalid_client_metadata");
  const { client_name: name = "MCP client", redirect_uris: redirects } =
    input.value;
  const id = random();
  yield* Grants.register({
    id,
    name,
    redirects: JSON.stringify(redirects),
    expiresAt: (yield* Clock.currentTimeMillis) + 90 * day,
  });
  return json(
    {
      client_id: id,
      client_name: name,
      redirect_uris: redirects,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    },
    201,
  );
});

const token = Effect.fn("McpOAuth.token")(function* (resource: string) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const input = Option.flatMap(
    yield* form(request),
    Schema.decodeUnknownOption(Token),
  );
  if (Option.isNone(input)) return invalid();
  const fields = input.value;
  if (fields.resource !== undefined && fields.resource !== resource)
    return invalid("invalid_target");
  // The first half is a secret family identifier, the second rotates.
  const family =
    fields.grant_type === "authorization_code"
      ? random()
      : fields.refresh_token.slice(0, 43);
  const familyDigest = yield* digest(family);
  const proof =
    fields.grant_type === "authorization_code"
      ? {
          code: yield* digest(fields.code),
          redirect: fields.redirect_uri,
          challenge: yield* digest(fields.code_verifier),
        }
      : { family: familyDigest, refresh: yield* digest(fields.refresh_token) };
  const access = random(),
    refresh = family + "." + random();
  const now = yield* Clock.currentTimeMillis;
  const lifetime = 900;
  const grant = yield* Grants.exchange(fields.client_id, resource, proof, {
    access: yield* digest(access),
    accessExpiresAt: now + lifetime * 1000,
    family: familyDigest,
    refresh: yield* digest(refresh),
  });
  if (!grant) return invalid("invalid_grant");
  return json({
    access_token: access,
    token_type: "Bearer",
    expires_in: Math.min(lifetime, Math.floor((grant.expiresAt - now) / 1000)),
    refresh_token: refresh,
    scope: grant.scopes.join(" "),
  });
});
const revoke = Effect.fn("McpOAuth.revoke")(function* () {
  const input = Option.flatMap(
    yield* form(yield* HttpServerRequest.HttpServerRequest),
    Schema.decodeUnknownOption(Revoke),
  );
  if (Option.isNone(input)) return invalid();
  yield* Grants.revoke({
    clientId: input.value.client_id,
    digest: yield* digest(input.value.token),
  });
  return Response.empty({ status: 200, headers });
});

interface Browser {
  readonly origin: string;
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly who: SignedInUser;
  readonly sessionId: string;
}
const apps = Effect.fn("McpOAuth.apps")(function* ({ who, request }: Browser) {
  if (request.method === "POST") {
    const input = Option.flatMap(
      yield* form(request),
      Schema.decodeUnknownOption(Schema.Struct({ grantId: opaque })),
    );
    if (Option.isNone(input)) return invalid();
    yield* Grants.revoke({ userId: who.userId, grantId: input.value.grantId });
    return Response.redirect("/mcp/apps", { status: 303, headers });
  }
  const { connected, activity } = yield* Grants.list(who.userId);
  const places = yield* (yield* Workspaces).places(who);
  const labels = new Map(
    places.flatMap(({ workspace, environments }) =>
      environments.map(
        (env) => [String(env.id), workspace.name + " / " + env.name] as const,
      ),
    ),
  );
  const label = (id: string) => escape(labels.get(id) ?? id);
  return page(
    "Connected apps",
    `<p>Apps you approved can read summaries until access expires or you sign out of the session that granted it. Each write requires your approval.</p>
  <p>To change permissions, revoke access and reconnect from your app with the <a href="/docs/cli/providers#approve-a-change">scopes you need</a>.</p>
  ${
    connected
      .map(
        (
          g,
        ) => `<article><strong>${escape(g.clientName)}</strong> · <bdi>${escape(new URL(g.redirect).origin)}</bdi>
  <p>${label(g.environmentId)}</p>
  <small>${g.scopes.map((s) => escape(scopes[s as keyof typeof scopes] ?? s)).join(" · ")}</small>
  <small>Expires ${new Date(g.expiresAt).toISOString()}</small>
  <form method="post"><button name="grantId" value="${escape(g.id)}">Revoke access</button></form></article>`,
      )
      .join("") || "<p>No connected apps.</p>"
  }
  <h2>Recent activity</h2>
  ${
    activity.length
      ? `<ul>${activity
          .map(
            (a) => `<li><strong>${escape(a.tool)}</strong> · ${escape(a.state)}
    <small>${escape(a.clientName)} · ${label(a.environmentId)}</small><small>${new Date(a.createdAt).toISOString()}</small></li>`,
          )
          .join("")}</ul>`
      : "<p>No recent activity.</p>"
  }
  <a href="/app">Return to dashboard</a>`,
  );
});

const consent = Effect.fn("McpOAuth.consent")(function* ({
  origin,
  request,
  who,
  sessionId,
}: Browser) {
  const url = new URL(request.url, origin);
  const query = Schema.decodeUnknownOption(Authorization)(
    UrlParams.toRecord(UrlParams.fromInput(url.searchParams)),
  );
  if (Option.isNone(query)) return invalid();
  const auth = query.value;
  const resource = origin + "/mcp";
  if (auth.resource !== undefined && auth.resource !== resource)
    return invalid("invalid_target");
  const client = yield* Grants.registered(auth.client_id);
  if (!client || !client.redirects.includes(auth.redirect_uri))
    return invalid("invalid_client");
  const requested = (auth.scope ?? read).split(" ").filter(Boolean);
  if (
    !requested.includes(read) ||
    requested.some((s) => !supported.includes(s))
  )
    return invalid("invalid_scope");
  const writes = Object.entries(scopes).filter(
    ([name]) => name !== read && requested.includes(name),
  );
  const callbackUrl = new URL(auth.redirect_uri);
  const secure = origin.startsWith("https:");
  // The cookie commits the browser to the exact request it reviewed, including
  // state, PKCE challenge and callback. Another tab can grant independently.
  const binding = yield* digest(JSON.stringify([sessionId, url.search]));
  const cookie = (secure ? "__Host-" : "") + "dh-mcp-" + auth.code_challenge;
  const set = (value: string) =>
    Response.setCookieUnsafe(cookie, value, {
      secure,
      httpOnly: true,
      path: "/",
      sameSite: "lax",
      maxAge: value ? "10 minutes" : "0 seconds",
    });
  if (request.method === "GET") {
    const places = yield* (yield* Workspaces).places(who);
    const environments = places.flatMap(({ workspace, environments }) =>
      environments.map(
        (env) =>
          `<option value="${escape(env.id)}">${escape(workspace.name)} / ${escape(env.name)} · ${escape(env.slug)}</option>`,
      ),
    );
    if (!environments.length)
      return page(
        "Choose an environment",
        '<p>Create an environment before connecting an app.</p><a href="/app">Open dashboard</a>',
      );
    return page(
      "Connect an app",
      `<p><strong><bdi>${escape(client.name)}</bdi></strong> wants access to one environment.</p>
    <p>The app supplies its own name. Only allow access if you trust the app and its callback address.</p>
    <pre><bdi>${escape(callbackUrl.origin)}</bdi></pre>
    <form method="post">
    <label>Environment<select required name="environmentId"><option value="">Choose an environment</option>${environments.join("")}</select></label>
    <label>Access expires after<select name="duration"><option value="hour">1 hour</option><option value="day" selected>1 day</option><option value="month">30 days</option></select></label>
    <fieldset><legend>Read access</legend>${escape(scopes[read])}. No payloads, headers or secrets.</fieldset>
    ${
      writes.length
        ? `<fieldset><legend>Optional permissions</legend>Each action needs your separate approval.
    ${writes.map(([name, label]) => `<label><input type="checkbox" name="${escape(name)}" autocomplete="off"> ${escape(label)}</label>`).join("")}</fieldset>`
        : ""
    }
    <button name="decision" value="allow">Allow access</button><button name="decision" value="deny" formnovalidate>Cancel</button></form>
    <p>Missing a permission? Reconnect from your app with the <a href="/docs/cli/providers#approve-a-change" rel="noreferrer">scope you need</a>.</p>
    <p><a href="/mcp/apps" rel="noreferrer">Manage connected apps</a></p>`,
      200,
      callbackUrl,
    ).pipe(set(binding));
  }
  if (request.cookies[cookie] !== binding) return invalid("access_denied", 403);
  const body = yield* form(request);
  if (Option.isNone(body)) return invalid();
  callbackUrl.searchParams.set("iss", origin);
  if (auth.state !== undefined)
    callbackUrl.searchParams.set("state", auth.state);
  if (body.value.decision === "deny") {
    callbackUrl.searchParams.set("error", "access_denied");
  } else {
    const approved = Schema.decodeUnknownOption(Consent)(body.value);
    if (Option.isNone(approved)) return invalid();
    const { environmentId, duration } = approved.value;
    yield* (yield* Access).toEnvironment(who, environmentId);
    const selected = [
      read,
      ...writes.flatMap(([name]) => (body.value[name] === "on" ? [name] : [])),
    ];
    const now = yield* Clock.currentTimeMillis;
    const code = random();
    yield* Grants.issue({
      id: random(),
      userId: who.userId,
      sessionId,
      environmentId,
      clientId: auth.client_id,
      clientName: client.name,
      resource,
      scopes: JSON.stringify(selected),
      redirect: auth.redirect_uri,
      challenge: auth.code_challenge,
      code: yield* digest(code),
      expiresAt: now + durations[duration],
      codeExpiresAt: now + 120_000,
    });
    callbackUrl.searchParams.set("code", code);
  }
  return Response.redirect(callbackUrl, { status: 303, headers }).pipe(set(""));
});

const browser = (
  options: Principals.Options,
  origin: string,
  handler: typeof consent | typeof apps,
) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (
      new URL(request.originalUrl).origin !== origin ||
      request.headers.authorization !== undefined ||
      (request.method === "POST" && request.headers.origin !== origin)
    )
      return invalid("access_denied", 403);
    const session = yield* options.auth
      .getSession()
      .pipe(Effect.provide(RuntimeContext.phantom));
    if (!session) return Response.empty({ status: 401, headers });
    const who = new SignedInUser({ userId: UserId.make(session.user.id) });
    return yield* handler({
      origin,
      request,
      who,
      sessionId: session.session.id,
    });
  }).pipe(
    Effect.catchTag("Forbidden", () =>
      Effect.succeed(invalid("access_denied", 403)),
    ),
    Effect.catch(unavailable),
  );

export const layer = (options: Principals.Options, origin: string) =>
  HttpRouter.use((router) =>
    Effect.gen(function* () {
      if (!options.signIn || !origin) return;
      const resource = origin + "/mcp";
      const metadata = json({
        resource,
        authorization_servers: [origin],
        scopes_supported: supported,
        bearer_methods_supported: ["header"],
      });
      yield* router.add(
        "GET",
        "/.well-known/oauth-protected-resource/mcp",
        metadata,
      );
      yield* router.add(
        "GET",
        "/.well-known/oauth-protected-resource",
        metadata,
      );
      yield* router.add(
        "GET",
        "/.well-known/oauth-authorization-server",
        json({
          issuer: origin,
          authorization_endpoint: resource + "/authorize",
          registration_endpoint: resource + "/register",
          token_endpoint: resource + "/token",
          revocation_endpoint: resource + "/revoke",
          token_endpoint_auth_methods_supported: ["none"],
          revocation_endpoint_auth_methods_supported: ["none"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
          scopes_supported: supported,
          authorization_response_iss_parameter_supported: true,
        }),
      );
      const limit = Effect.provideService(
        HttpServerRequest.MaxBodySize,
        ByteSize.kibibytes(32),
      );
      yield* router.add(
        "POST",
        "/mcp/register",
        register().pipe(limit, Effect.catch(unavailable)),
      );
      yield* router.add(
        "POST",
        "/mcp/token",
        token(resource).pipe(limit, Effect.catch(unavailable)),
      );
      yield* router.add(
        "POST",
        "/mcp/revoke",
        revoke().pipe(limit, Effect.catch(unavailable)),
      );
      for (const method of ["GET", "POST"] as const) {
        yield* router.add(
          method,
          "/mcp/authorize",
          browser(options, origin, consent).pipe(limit),
        );
        yield* router.add(
          method,
          "/mcp/apps",
          browser(options, origin, apps).pipe(limit),
        );
      }
    }),
  );
