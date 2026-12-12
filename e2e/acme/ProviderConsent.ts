/**
 * Two local OAuth servers and webhook APIs for the hosted browser journeys.
 * Keep the signing key each party actually chose during registration. A test
 * can request an event by endpoint but can neither supply nor read that key.
 */
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { Clock, Effect, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

const Query = Schema.Struct({
  client_id: Schema.Literals(["github", "polar-sandbox"]),
  redirect_uri: Schema.String.check(
    Schema.isPattern(
      /^http:\/\/localhost:\d+\/v1\/connections\/oauth\/(github|polar-sandbox)\/callback$/,
    ),
  ),
  response_type: Schema.Literal("code"),
  scope: Schema.String,
  sub_type: Schema.optionalKey(Schema.Literal("organization")),
  state: Schema.NonEmptyString,
  code_challenge: Schema.NonEmptyString,
  code_challenge_method: Schema.Literal("S256"),
});
type Grant = typeof Query.Type;
const Endpoint = Schema.String.check(
  Schema.isPattern(/^http:\/\/localhost:\d+\/in\/[a-zA-Z0-9_-]+\/[a-z0-9_-]+$/),
);
const Github = Schema.Struct({
  name: Schema.Literal("web"),
  active: Schema.Literal(true),
  events: Schema.Array(Schema.String),
  config: Schema.Struct({
    url: Endpoint,
    secret: Schema.NonEmptyString,
    content_type: Schema.Literal("json"),
    insecure_ssl: Schema.Literal("0"),
  }),
});
const Polar = Schema.Struct({
  url: Endpoint,
  events: Schema.Array(Schema.String),
  api_version: Schema.Literal("2026-10"),
  format: Schema.Literal("raw"),
});
const Emit = Schema.Struct({
  endpoint: Endpoint,
  event: Schema.String,
  tamper: Schema.Boolean,
});
const bad = () =>
  HttpServerResponse.text("The mock provider rejected the request.", {
    status: 400,
  });
const json = (value: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(value, { status });
const now = "2026-12-01T00:00:00Z";

export const routes = () => {
  const grants = new Map<string, Grant>();
  const tokens = new Map<string, Grant>();
  const hooks = new Map<
    string,
    { key: Buffer; github: boolean; events: readonly string[] }
  >();
  const authorize = (github: boolean) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const parsed = Schema.decodeUnknownOption(Query)(
        Object.fromEntries(new URL(request.url, "http://acme").searchParams),
      );
      if (Option.isNone(parsed)) return bad();
      const grant = parsed.value;
      if (
        grant.client_id !== (github ? "github" : "polar-sandbox") ||
        grant.sub_type !== (github ? undefined : "organization") ||
        grant.scope !== (github ? "write:repo_hook" : "webhooks:write") ||
        !grant.redirect_uri.endsWith("/" + grant.client_id + "/callback")
      )
        return bad();
      const code = randomUUID();
      grants.set(code, grant);
      const back =
        grant.redirect_uri + "?state=" + encodeURIComponent(grant.state);
      return HttpServerResponse.text(
        "<!doctype html><title>Mock consent</title><h1>" +
          (github ? "GitHub" : "Polar sandbox") +
          '</h1><a id="allow" href="' +
          back +
          "&amp;code=" +
          code +
          '">Authorize</a><a id="deny" href="' +
          back +
          '&amp;error=access_denied">Deny</a><a id="invalid" href="' +
          grant.redirect_uri +
          "?state=invalid&amp;code=" +
          code +
          '">Wrong state</a>',
        {
          contentType: "text/html",
          headers: {
            "cache-control": "no-store",
            "referrer-policy": "no-referrer",
          },
        },
      );
    });
  const exchange = (github: boolean) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const form = new URLSearchParams(yield* request.text.pipe(Effect.orDie));
      const code = form.get("code") ?? "";
      const grant = grants.get(code);
      grants.delete(code);
      if (
        !grant ||
        github !== (grant.client_id === "github") ||
        form.get("client_id") !== grant.client_id ||
        form.get("client_secret") !== "test-only" ||
        form.get("redirect_uri") !== grant.redirect_uri ||
        form.get("grant_type") !== "authorization_code" ||
        createHash("sha256")
          .update(form.get("code_verifier") ?? "")
          .digest("base64url") !== grant.code_challenge
      )
        return bad();
      const token = randomUUID();
      tokens.set("Bearer " + token, grant);
      return json({
        access_token: token,
        token_type: "bearer",
        scope: grant.scope,
        expires_in: 3600,
      });
    });
  const register = (github: boolean) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const bearer = request.headers.authorization ?? "";
      const grant = tokens.get(bearer);
      tokens.delete(bearer);
      if (!grant || github !== (grant.client_id === "github")) return bad();
      const body = yield* request.json.pipe(Effect.orDie);
      if (github) {
        const parsed = Schema.decodeUnknownOption(Github)(body);
        if (
          Option.isNone(parsed) ||
          request.headers["x-github-api-version"] !== "2022-11-28"
        )
          return bad();
        const { config, events } = parsed.value;
        if (hooks.has(config.url)) return bad();
        hooks.set(config.url, {
          key: Buffer.from(config.secret),
          github,
          events,
        });
        return json(
          {
            name: "web",
            active: true,
            events,
            config: {
              url: config.url,
              insecure_ssl: "0",
              content_type: "json",
            },
            type: "Repository",
            id: 123,
            created_at: now,
            updated_at: now,
            url: "https://api.github.com/repos/example/demo/hooks/123",
            test_url: "https://api.github.com/hooks/123/tests",
            ping_url: "https://api.github.com/hooks/123/pings",
            last_response: { code: null, status: null, message: null },
          },
          201,
        );
      }
      const parsed = Schema.decodeUnknownOption(Polar)(body);
      if (
        Option.isNone(parsed) ||
        request.headers["polar-version"] !== "2026-10" ||
        hooks.has(parsed.value.url)
      )
        return bad();
      const key = randomBytes(32);
      hooks.set(parsed.value.url, { key, github, events: parsed.value.events });
      return json(
        {
          ...parsed.value,
          id: randomUUID(),
          organization_id: randomUUID(),
          external_id: null,
          created_at: now,
          modified_at: null,
          secret: "whsec_" + key.toString("base64"),
          enabled: true,
          uses_standard_webhook_signature: true,
        },
        201,
      );
    });
  const emit = Effect.gen(function* () {
    const parsed = yield* HttpServerRequest.schemaBodyJson(Emit).pipe(
      Effect.option,
    );
    if (Option.isNone(parsed)) return bad();
    const { endpoint, event, tamper } = parsed.value;
    const hook = hooks.get(endpoint);
    if (!hook || !hook.events.includes(event))
      return HttpServerResponse.empty({ status: 404 });
    const body = JSON.stringify(
      hook.github
        ? { ref: "refs/heads/main", repository: { full_name: "example/demo" } }
        : { type: event, data: { id: "sub_example" } },
    );
    const stamp = String(Math.floor((yield* Clock.currentTimeMillis) / 1000));
    const id = randomUUID();
    const mac = createHmac("sha256", hook.key);
    const headers = new Headers({ "content-type": "application/json" });
    if (hook.github) {
      headers.set("x-github-event", event);
      headers.set(
        "x-hub-signature-256",
        "sha256=" + mac.update(body).digest("hex"),
      );
    } else {
      headers.set("webhook-id", id);
      headers.set("webhook-timestamp", stamp);
      headers.set(
        "webhook-signature",
        "v1," + mac.update(id + "." + stamp + "." + body).digest("base64"),
      );
    }
    const response = yield* Effect.promise(() =>
      fetch(endpoint, {
        method: "POST",
        headers,
        body: tamper ? body + " " : body,
        redirect: "error",
      }),
    );
    return HttpServerResponse.text(body, { status: response.status });
  });
  return [
    HttpRouter.route("GET", "/login/oauth/authorize", authorize(true)),
    HttpRouter.route("GET", "/oauth2/authorize", authorize(false)),
    HttpRouter.route("POST", "/login/oauth/access_token", exchange(true)),
    HttpRouter.route("POST", "/v1/oauth2/token", exchange(false)),
    HttpRouter.route("POST", "/repos/example/demo/hooks", register(true)),
    HttpRouter.route("POST", "/v1/webhooks/endpoints", register(false)),
    HttpRouter.route("POST", "/oauth-fixture/emit", emit),
  ];
};
