/** An approval link can travel through a CLI or MCP. It must not disclose the
 * destination, grant a different user access or substitute for a browser cookie. */
import { expect } from "bun:test";
import { local } from "@durablehooks/kernel/EnvironmentId";
import { ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import {
  KeyHolder,
  SignedInUser,
} from "@durablehooks/tenancy/domain/Principal";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { it } from "@durablehooks/testing/it";
import { ConfigProvider, Effect, Redacted } from "effect";
import {
  HttpClient,
  HttpClientResponse,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { TestClock } from "effect/testing";
import * as OAuth from "../src/ProviderOAuth.ts";

const owner = new SignedInUser({ userId: UserId.make("owner") });
const other = new SignedInUser({ userId: UserId.make("other") });
const input = {
  provider: "github",
  repository: "sample/project",
  source: "git",
  destination: "app",
  url: "https://private.example/hooks",
} as const;
const config = {
  apps: { github: { id: "test", secret: Redacted.make("synthetic-secret") } },
  simulator: undefined,
};
const client = OAuth.client(config, "https://app.example", "github")!;
const request = (url: string, cookie = "") =>
  Effect.provideService(
    HttpServerRequest.HttpServerRequest,
    HttpServerRequest.fromWeb(new Request(url, { headers: { cookie } })),
  );
it.effect(
  "a link and its cookie are short-lived and bound to a user, client and state",
  () =>
    Effect.gen(function* () {
      expect(
        OAuth.client(config, "http://app.example", "github"),
      ).toBeUndefined();
      expect(
        OAuth.client(config, "https://app.example", "polar"),
      ).toBeUndefined();
      const { url } = yield* OAuth.approval(client, local, input, owner, input);
      expect(url).not.toContain("private.example");
      const begin = OAuth.begin(client, owner).pipe(request(url));
      yield* OAuth.begin(client, other).pipe(request(url), Effect.flip);
      yield* OAuth.begin({ ...client, id: "replacement" }, owner).pipe(
        request(url),
        Effect.flip,
      );
      const { response } = yield* begin;
      const headers = HttpServerResponse.toWeb(response).headers;
      const set = headers.get("set-cookie") ?? "";
      expect(set).toContain("__Host-");
      expect(set.toLowerCase()).toContain("httponly");
      expect(set.toLowerCase()).toContain("secure");
      expect(set.toLowerCase()).toContain("samesite=lax");
      expect(headers.get("referrer-policy")).toBe("no-referrer");
      const cookie = set.split(";")[0] ?? "";
      const redirect = new URL(headers.get("location")!);
      expect(redirect.origin).toBe("https://github.com");
      const state = redirect.searchParams.get("state");
      const back = client.callback + "?code=grant&state=" + state;
      const callback = OAuth.callback(client, owner);
      yield* callback.pipe(request(back), Effect.flip);
      yield* callback.pipe(request(back, cookie + "bad"), Effect.flip);
      yield* callback.pipe(request(back + "bad", cookie), Effect.flip);
      yield* OAuth.callback(client, other).pipe(
        request(back, cookie),
        Effect.flip,
      );
      const valid = yield* callback.pipe(request(back, cookie));
      expect(valid.input).toEqual(input);
      expect(valid.grant).not.toBeNull();
      expect(JSON.stringify(valid.grant)).not.toContain("grant");
      yield* TestClock.adjust("10 minutes");
      yield* begin.pipe(Effect.flip);
      yield* callback.pipe(request(back, cookie), Effect.flip);
    }),
);

it.effect("two approvals in one browser can finish in either order", () =>
  Effect.gen(function* () {
    const start = (source: string) =>
      Effect.gen(function* () {
        const link = yield* OAuth.approval(
          client,
          local,
          { ...input, source },
          owner,
          input,
        );
        const { response } = yield* OAuth.begin(client, owner).pipe(
          request(link.url),
        );
        const headers = HttpServerResponse.toWeb(response).headers;
        const cookie = headers.get("set-cookie")!.split(";")[0]!;
        const state = new URL(headers.get("location")!).searchParams.get(
          "state",
        );
        return { cookie, back: client.callback + "?code=test&state=" + state };
      });
    const a = yield* start("one");
    const b = yield* start("two");
    expect(a.cookie.split("=")[0]).not.toBe(b.cookie.split("=")[0]);
    const callback = OAuth.callback(client, owner);
    const first = yield* callback.pipe(
      request(a.back, a.cookie + "; " + b.cookie),
    );
    expect(first.input.source).toBe("one");
    const cleared = HttpServerResponse.toWeb(
      OAuth.finish(client, first.state, "/app"),
    ).headers.get("set-cookie")!;
    expect(cleared.split("=")[0]).toBe(a.cookie.split("=")[0]);
    expect((yield* callback.pipe(request(b.back, b.cookie))).input.source).toBe(
      "two",
    );
    yield* callback.pipe(request(a.back, b.cookie), Effect.flip);
  }),
);

it.effect(
  "declines underscoped grants and never copies a provider response into the error",
  () =>
    Effect.gen(function* () {
      const grant = {
        code: Redacted.make("private-code"),
        verifier: Redacted.make("private-proof"),
      };
      for (const status of [200, 400]) {
        const fake = HttpClient.make((req) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              req,
              Response.json(
                {
                  access_token: "private-token",
                  scope: "read:user",
                  error_description: "private-status",
                },
                { status },
              ),
            ),
          ),
        );
        const error = yield* OAuth.exchange(client, grant).pipe(
          Effect.provideService(HttpClient.HttpClient, fake),
          Effect.flip,
        );
        expect(error.message).toContain("No route was created");
        expect(JSON.stringify(error)).not.toContain("private-");
      }
    }),
);

it.effect(
  "loads only configured apps from the deployment secret and redacts their client secrets",
  () =>
    Effect.gen(function* () {
      const load = (raw: string) =>
        OAuth.settings.pipe(
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromUnknown({
                DURABLEHOOKS_CONNECTION_OAUTH: raw,
              }),
            ),
          ),
        );
      expect((yield* load("")).apps).toEqual({});
      const deployed = yield* load(
        JSON.stringify({
          "polar-sandbox": { id: "example", secret: "keep-this-private" },
        }),
      );
      expect(JSON.stringify(deployed)).not.toContain("keep-this-private");
      expect(
        OAuth.client(deployed, "https://app.example", "polar"),
      ).toBeUndefined();
      const sandbox = OAuth.client(
        deployed,
        "https://app.example",
        "polar-sandbox",
      );
      expect(sandbox?.authorization).toBe(
        "https://sandbox.polar.sh/oauth2/authorize",
      );
      expect(sandbox?.token).toBe(
        "https://sandbox-api.polar.sh/v1/oauth2/token",
      );
      expect(sandbox?.callback).toBe(
        "https://app.example/v1/connections/oauth/polar-sandbox/callback",
      );
    }),
);

it.effect(
  "a key can only propose a connection and its member sees the target before continuing",
  () =>
    Effect.gen(function* () {
      const key = new KeyHolder({
        environmentId: local,
        keyId: ApiKeyId.make("key_00000000000000000000000000"),
      });
      const { url } = yield* OAuth.approval(
        client,
        local,
        { ...input, url: "https://ignored.example", via: "listen" },
        key,
        { url: input.url },
      );
      yield* OAuth.begin(client, key).pipe(request(url), Effect.flip);
      const { response } = yield* OAuth.begin(client, owner).pipe(request(url));
      const review = HttpServerResponse.toWeb(response);
      expect(review.status).toBe(200);
      expect(review.headers.has("location")).toBe(false);
      const html = yield* Effect.promise(() => review.text());
      for (const detail of [
        input.url,
        input.repository,
        local,
        "Continue to GitHub",
      ])
        expect(html).toContain(detail);
      expect(html).not.toContain("synthetic-secret");
      expect(html).not.toContain("via dh listen");
    }),
);

it.effect(
  "independent managed secrets enable only their own provider and cannot enter the local simulator",
  () =>
    Effect.gen(function* () {
      const config = {
        DURABLEHOOKS_CONNECTION_POLAR: JSON.stringify({
          id: "live",
          secret: "test-live",
        }),
        DURABLEHOOKS_CONNECTION_POLAR_SANDBOX: JSON.stringify({
          id: "sandbox",
          secret: "test-sandbox",
        }),
        DURABLEHOOKS_CONNECTION_GITHUB: "",
      };
      const load = (extra: Record<string, string>) =>
        OAuth.settings.pipe(
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromUnknown({ ...config, ...extra }),
            ),
          ),
        );
      const hosted = yield* load({});
      expect(hosted.apps.polar?.id).toBe("live");
      expect(hosted.apps["polar-sandbox"]?.id).toBe("sandbox");
      expect(hosted.apps.github).toBeUndefined();
      expect(JSON.stringify(hosted)).not.toContain("test-live");
      const overridden = yield* load({
        DURABLEHOOKS_CONNECTION_OAUTH: JSON.stringify({
          polar: { id: "override", secret: "test-only" },
        }),
      });
      expect(overridden.apps.polar?.id).toBe("override");
      expect(overridden.apps["polar-sandbox"]?.id).toBe("sandbox");
      const broken = yield* Effect.exit(
        load({ DURABLEHOOKS_CONNECTION_SIMULATOR: "http://127.0.0.1:9000" }),
      );
      expect(broken._tag).toBe("Failure");
    }),
);
