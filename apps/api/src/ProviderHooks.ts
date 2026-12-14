/**
 * One-shot registration. Tokens only reach a fixed provider origin. Creation
 * is not idempotent, so never follow redirects or retry an ambiguous POST.
 * SDK errors can contain response bodies, including the endpoint key.
 */
import { credentials } from "@distilled.cloud/github/Credentials";
import * as GitHubRetry from "@distilled.cloud/github/Retry";
import { createWebhook } from "@distilled.cloud/github/repos";
import { fromApiKey } from "@distilled.cloud/polar/Credentials";
import * as PolarRetry from "@distilled.cloud/polar/Retry";
import {
  webhooksCreateWebhookEndpoint,
  type WebhooksCreateWebhookEndpointRequestApiVersion,
} from "@distilled.cloud/polar/polar";
import type { Client } from "@durablehooks/environment/EnvironmentClient";
import type { ConnectRequest } from "@durablehooks/routing/domain/Connect";
import {
  providers,
  version,
  SetupError,
  type Setup,
} from "@durablehooks/api/Providers";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { Effect, Redacted } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

const failed = () =>
  new SetupError({
    message:
      "Registration could not be confirmed. Check the provider and routing before retrying. If a hook exists, verify its destination and set its secret manually. Request redelivery for events signed with a lost key.",
  });

const register = Effect.fn("ProviderHooks.register")(
  function* (
    input: Setup,
    url: string,
    events: readonly string[],
    token: Redacted.Redacted<string>,
    simulator?: string,
  ) {
    const same = (actual: readonly string[]) =>
      actual.length === events.length &&
      events.every((event) => actual.includes(event));
    if (input.provider === "github") {
      const [owner, repo] = input.repository?.split("/") ?? [];
      if (!owner || !repo) return yield* failed();
      const secret = yield* SigningSecret.generate();
      const hook = yield* createWebhook({
        owner,
        repo,
        name: "web",
        active: true,
        events: [...events],
        config: { url, content_type: "json", insecure_ssl: "0", secret },
      }).pipe(
        GitHubRetry.none,
        Effect.provide(
          credentials({
            token,
            ...(simulator ? { apiBaseUrl: simulator } : {}),
          }),
        ),
      );
      if (!hook.active || hook.config.url !== url || !same(hook.events))
        return yield* failed();
      return secret;
    }
    const client = yield* HttpClient.HttpClient;
    const endpoint = yield* webhooksCreateWebhookEndpoint({
      url,
      events: [...events],
      format: "raw",
      api_version:
        version satisfies WebhooksCreateWebhookEndpointRequestApiVersion,
    }).pipe(
      PolarRetry.none,
      Effect.provide(
        fromApiKey({
          apiKey: token,
          apiBaseUrl:
            simulator ??
            (input.sandbox
              ? "https://sandbox-api.polar.sh"
              : "https://api.polar.sh"),
        }),
      ),
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.mapRequest(
          client,
          HttpClientRequest.setHeader("Polar-Version", version),
        ),
      ),
    );
    if (
      !endpoint.uses_standard_webhook_signature ||
      endpoint.api_version !== version ||
      endpoint.format !== "raw" ||
      !endpoint.enabled ||
      endpoint.url !== url ||
      !same(endpoint.events)
    )
      return yield* failed();
    return typeof endpoint.secret === "string"
      ? Redacted.make(endpoint.secret)
      : endpoint.secret;
  },
  Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
  Effect.timeout("15 seconds"),
  Effect.mapError(failed),
  Effect.withTracerEnabled(false),
);

// In workerd these RPCs require Alchemy's runtime. The same three calls
// on the in-memory environment have no runtime dependency.
type SetupClient<R> = {
  [K in "listSecrets" | "connectDestination" | "setSourceSecret"]: (
    ...args: Parameters<Client[K]>
  ) => Effect.Effect<
    Effect.Success<ReturnType<Client[K]>>,
    Effect.Error<ReturnType<Client[K]>>,
    R
  >;
};

/** Only connect after the caller and destination have passed the API's access
 * and address checks. Never put the provider credential in the object RPC. */
export const setup = Effect.fn("ProviderHooks.setup")(function* <R>(
  object: SetupClient<R>,
  read: Omit<ConnectRequest, "verify" | "exclusive">,
  payload: Setup,
  endpoint: string,
  by: string,
  simulator?: string,
) {
  const { provider, token } = payload;
  const info = providers[provider];
  const events = payload.events ?? info.defaults;
  if (token) {
    const secrets = yield* object.listSecrets();
    if (
      secrets.some(
        (secret) => secret.kind === "source" && secret.name === read.source,
      )
    )
      return yield* new SetupError({
        message: "Source already has a secret. Use another source name.",
      });
  }

  // Commit enforcement before giving the provider its address. Early
  // events are held and can be checked again after the key is saved.
  const reserved = yield* object.connectDestination({
    ...read,
    verify: provider,
    exclusive: token !== undefined,
    by,
  });
  if (token) {
    const secret = yield* register(payload, endpoint, events, token, simulator);
    yield* object
      .setSourceSecret({
        source: read.source,
        secret,
        keepPreviousSeconds: 0,
        setBy: by,
        initial: true,
        reservationVersion: reserved.version,
      })
      .pipe(
        Effect.mapError(
          () =>
            new SetupError({
              message:
                "Webhook created but setup could not finish. Disable the hook and check routing and secrets. After restoring verification, request redelivery for events signed with a lost key.",
            }),
        ),
      );
  }
  return {
    created: reserved.created,
    result: {
      source: read.source,
      destination: read.destination,
      provider,
      endpoint,
      registered: token !== undefined,
      events,
      instructions: info.instructions,
    },
  };
});
