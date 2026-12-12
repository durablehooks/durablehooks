/**
 * One confidential OAuth client per Polar server. Registration (RFC 7591)
 * needs no credentials. Distilled currently attaches a bearer token to every
 * Polar operation and declares the registration response as unknown, so this
 * bootstrap speaks the two registration calls directly. Webhook setup still
 * uses Distilled. The management token never goes to the deployed Worker.
 */
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { Effect, Redacted, Schema } from "effect";
import { domain } from "./Domain.ts";

type App = "polar" | "polar-sandbox";
type Secret = Redacted.Redacted<string>;
type Registered = {
  readonly app: App;
  readonly clientId: string;
  readonly credentials: Secret;
  readonly management: Secret;
};
export type PolarOAuth = Resource<
  "Durablehooks.PolarOAuth",
  { readonly app: App },
  Registered
>;
export const PolarOAuth = Resource<PolarOAuth>("Durablehooks.PolarOAuth");
export class RegistrationError extends Schema.TaggedError<RegistrationError>()(
  "RegistrationError",
  { message: Schema.String },
) {}

const origin = "https://" + domain;
const address = (app: App) =>
  (app === "polar" ? "https://api.polar.sh" : "https://sandbox-api.polar.sh") +
  "/v1/oauth2/register";
const metadata = (app: App) => ({
  client_name: app === "polar" ? "Durablehooks" : "Durablehooks Sandbox",
  client_uri: origin,
  redirect_uris: [origin + "/v1/connections/oauth/" + app + "/callback"],
  grant_types: ["authorization_code"],
  response_types: ["code"],
  token_endpoint_auth_method: "client_secret_post",
  default_sub_type: "organization",
  scope: "webhooks:write",
});
const secret = Schema.RedactedFromValue(Schema.NonEmptyString);
const details = (app: App) =>
  Schema.Struct({
    client_id: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/)),
    redirect_uris: Schema.Tuple([
      Schema.Literal(origin + "/v1/connections/oauth/" + app + "/callback"),
    ]),
    scope: Schema.Literal("webhooks:write"),
    token_endpoint_auth_method: Schema.Literal("client_secret_post"),
  });
export const deploymentValue = (id: string, value: Secret) =>
  Redacted.make(JSON.stringify({ id, secret: Redacted.value(value) }));

export type Send = (url: string, init: RequestInit) => Promise<Response>;
const failure = (app: App) =>
  new RegistrationError({
    message:
      "Could not confirm the " +
      app +
      " OAuth registration. Check Polar and the saved bootstrap state before retrying. No existing client was replaced.",
  });
const request = Effect.fn("PolarOAuth.request")(function* (
  send: Send,
  app: App,
  existing?: Registered,
) {
  const url = address(app);
  return yield* Effect.tryPromise({
    try: async (signal) => {
      const response = await send(
        existing ? url + "/" + encodeURIComponent(existing.clientId) : url,
        {
          method: existing ? "GET" : "POST",
          headers: {
            accept: "application/json",
            "Polar-Version": "2026-10",
            ...(existing
              ? {
                  authorization:
                    "Bearer " + Redacted.value(existing.management),
                }
              : { "content-type": "application/json" }),
          },
          ...(existing ? {} : { body: JSON.stringify(metadata(app)) }),
          redirect: "manual",
          signal,
        },
      );
      if (response.status !== 200 && (existing || response.status !== 201))
        throw failure(app);
      const body: unknown = await response.json();
      return body;
    },
    catch: () => failure(app),
  }).pipe(
    Effect.timeout("15 seconds"),
    Effect.mapError(() => failure(app)),
  );
}, Effect.withTracerEnabled(false));

export const PolarOAuthProvider = (send: Send = fetch) =>
  Provider.succeed(PolarOAuth, {
    diff: ({ news, output }) =>
      Effect.gen(function* () {
        if (!isResolved(news)) return undefined;
        if (output && output.app !== news.app) return yield* failure(news.app);
        // An explicit run checks the remote client even when its props match.
        return output ? ({ action: "update" } as const) : undefined;
      }),
    reconcile: ({ news: { app }, output }) =>
      Effect.gen(function* () {
        if (output && output.app !== app) return yield* failure(app);
        const body = yield* request(send, app, output);
        if (output) {
          const found = yield* Schema.decodeUnknownEffect(details(app))(
            body,
          ).pipe(Effect.mapError(() => failure(app)));
          if (found.client_id !== output.clientId) return yield* failure(app);
          return output;
        }
        const created = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            ...details(app).fields,
            client_secret: secret,
            registration_access_token: secret,
          }),
        )(body).pipe(Effect.mapError(() => failure(app)));
        return {
          app,
          clientId: created.client_id,
          credentials: deploymentValue(
            created.client_id,
            created.client_secret,
          ),
          management: created.registration_access_token,
        };
      }),
    read: ({ output }) => Effect.succeed(output),
    list: () => Effect.succeed([]),
    delete: () => Effect.void,
  });
