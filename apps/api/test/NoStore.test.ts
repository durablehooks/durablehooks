/**
 * Every answer under a secret's path, and under alerts', is `no-store`, whatever its status;
 * nothing else is touched.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import * as NoStore from "../src/NoStore.ts";

const app = HttpRouter.toWebHandler(
  Layer.mergeAll(
    HttpRouter.add(
      "GET",
      "/v1/environments/:id/destinations/:name/secret",
      HttpServerResponse.text("whsec_..."),
    ),
    HttpRouter.add(
      "POST",
      "/v1/environments/:id/destinations/:name/secret/roll",
      HttpServerResponse.text("whsec_..."),
    ),
    HttpRouter.add(
      "PUT",
      "/v1/environments/:id/sources/:name/secret",
      HttpServerResponse.empty({ status: 404 }),
    ),
    HttpRouter.add(
      "*",
      "/v1/environments/:id/alerts",
      HttpServerResponse.text("{}"),
    ),
    HttpRouter.add(
      "POST",
      "/v1/environments/:id/alerts/test",
      HttpServerResponse.text("{}"),
    ),
    HttpRouter.add(
      "GET",
      "/v1/environments/:id/secrets",
      HttpServerResponse.text("[]"),
    ),
    HttpRouter.add(
      "*",
      "/v1/environments/:id/routing/providers",
      HttpServerResponse.text("{}"),
    ),
    HttpRouter.add(
      "POST",
      "/v1/environments/:id/routing/authorize",
      HttpServerResponse.text("{}"),
    ),
    HttpRouter.add(
      "GET",
      "/v1/connections/oauth/:app/start",
      HttpServerResponse.empty({ status: 302 }),
    ),
    HttpRouter.add(
      "GET",
      "/v1/connections/oauth/:app/callback",
      HttpServerResponse.empty({ status: 400 }),
    ),
    NoStore.layer,
  ),
  { disableLogger: true },
);
afterAll(() => app.dispose());

const send = (method: string, path: string) =>
  app.handler(new Request(`http://api.test${path}`, { method }));

describe("NoStore", () => {
  test("an answer under a secret's path is not stored, whatever it is", async () => {
    for (const [method, path] of [
      ["GET", "/v1/environments/env_1/routing/providers"],
      ["POST", "/v1/environments/env_1/routing/providers"],
      ["POST", "/v1/environments/env_1/routing/authorize"],
      ["GET", "/v1/connections/oauth/github/start?ticket=example"],
      ["GET", "/v1/connections/oauth/polar/callback?code=example"],
      ["GET", "/v1/environments/env_1/destinations/app/secret"],
      ["POST", "/v1/environments/env_1/destinations/app/secret/roll"],
      ["PUT", "/v1/environments/env_1/sources/stripe/secret"],
      ["GET", "/v1/environments/env_1/alerts"],
      ["PUT", "/v1/environments/env_1/alerts"],
      ["POST", "/v1/environments/env_1/alerts/test"],
    ] as const) {
      const response = await send(method, path);
      expect([path, response.headers.get("cache-control")]).toEqual([
        path,
        "no-store",
      ]);
    }
  });

  test("a path the router matches, however it is written, is not stored either", async () => {
    for (const path of [
      "/v1//environments/env_1/destinations/app/secret",
      "//v1/environments/env_1/destinations//app/secret",
      "/v1/environments/env_1/destinations/app/SECRET",
      "/v1/environments/env_1/destinations/app/%73ecret",
    ]) {
      const response = await send("GET", path);
      expect(response.status).toBe(200);
      expect([path, response.headers.get("cache-control")]).toEqual([
        path,
        "no-store",
      ]);
    }
  });

  test("anything else is left as it was", async () => {
    const response = await send("GET", "/v1/environments/env_1/secrets");
    expect(response.headers.get("cache-control")).toBeNull();
    expect(NoStore.carriesSecret("/v1/environments/env_1/secretsx")).toBe(
      false,
    );
    expect(NoStore.carriesSecret("/v1/environments/env_1/alertsx")).toBe(false);
  });
});
