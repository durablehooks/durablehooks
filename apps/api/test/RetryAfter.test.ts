/**
 * Every 503 the API Worker answers says when to try again, whichever route
 * answered it, and so does a limit's 429, with the wait Better Auth gave;
 * nothing else is touched.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { ServiceUnavailable } from "@durablehooks/api/Api";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { refusal } from "../src/Refusal.ts";
import * as RetryAfter from "../src/RetryAfter.ts";

const app = HttpRouter.toWebHandler(
  Layer.mergeAll(
    HttpRouter.add("GET", "/down", HttpServerResponse.empty({ status: 503 })),
    HttpRouter.add(
      "GET",
      "/refused",
      refusal(
        ServiceUnavailable,
        new ServiceUnavailable({ message: "Try again." }),
        503,
      ),
    ),
    HttpRouter.add(
      "GET",
      "/says",
      HttpServerResponse.empty({
        status: 503,
        headers: { "retry-after": "30" },
      }),
    ),
    HttpRouter.add(
      "GET",
      "/limited",
      HttpServerResponse.empty({
        status: 429,
        headers: { "x-retry-after": "42" },
      }),
    ),
    HttpRouter.add("GET", "/up", HttpServerResponse.text("ok")),
    HttpRouter.add(
      "GET",
      "/broken",
      Effect.succeed(HttpServerResponse.empty({ status: 500 })),
    ),
    RetryAfter.layer,
  ),
  { disableLogger: true },
);
afterAll(() => app.dispose());

const get = (path: string) =>
  app.handler(new Request(`http://api.test${path}`));

describe("RetryAfter", () => {
  test("a 503 is told when to try again", async () => {
    const response = await get("/down");
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe(
      RetryAfter.retryAfterSeconds,
    );
  });

  test("so is a refusal's 503, with its body as it was", async () => {
    const response = await get("/refused");
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("1");
    expect(await response.json()).toEqual({
      _tag: "ServiceUnavailable",
      message: "Try again.",
    });
  });

  test("a 503 that already says when is left to say it", async () => {
    const response = await get("/says");
    expect(response.headers.get("retry-after")).toBe("30");
  });

  test("a limit's 429 says the wait Better Auth gave, as Retry-After", async () => {
    const response = await get("/limited");
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("42");
  });

  test("anything else is not told to try again", async () => {
    for (const path of ["/up", "/broken"]) {
      const response = await get(path);
      expect(response.headers.get("retry-after")).toBeNull();
    }
  });
});
