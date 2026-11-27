import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect } from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpServerResponse } from "effect/http";
import * as DevicePage from "../src/DevicePage.ts";

/** The page as a browser receives it. */
const served = (signIn: boolean) =>
  DevicePage.response({ signIn }).pipe(
    Effect.map(HttpServerResponse.toWeb),
    Effect.flatMap((response) =>
      Effect.promise(async () => ({
        status: response.status,
        headers: response.headers,
        body: await response.text(),
      })),
    ),
    Effect.provide(SecureRandom.layerWebCrypto),
  );

const nonceOf = (policy: string | null) =>
  /script-src 'nonce-([0-9a-f]+)'/.exec(policy ?? "")?.[1];

describe("DevicePage", () => {
  it.effect(
    "is an HTML page that cannot be framed, cached or referred from",
    () =>
      Effect.gen(function* () {
        const page = yield* served(true);

        expect(page.status).toBe(200);
        expect(page.headers.get("content-type")).toBe(
          "text/html; charset=utf-8",
        );
        expect(page.headers.get("x-frame-options")).toBe("DENY");
        expect(page.headers.get("referrer-policy")).toBe("no-referrer");
        expect(page.headers.get("cache-control")).toBe("no-store");
      }),
  );

  it.effect("allows only its own style and script, by a nonce", () =>
    Effect.gen(function* () {
      const page = yield* served(true);
      const policy = page.headers.get("content-security-policy");
      const nonce = nonceOf(policy);

      expect(policy?.split("; ").sort()).toEqual(
        [
          "default-src 'none'",
          `style-src 'nonce-${nonce}'`,
          `script-src 'nonce-${nonce}'`,
          "connect-src 'self'",
          "form-action 'self'",
          "frame-ancestors 'none'",
          "base-uri 'none'",
        ].sort(),
      );
      expect(nonce).toMatch(/^[0-9a-f]{32}$/);
      expect(page.body).toContain(`<style nonce="${nonce}">`);
      expect(page.body).toContain(`<script nonce="${nonce}">`);
      expect(page.body.match(/<script/g)).toHaveLength(1);
      expect(page.body.match(/<style/g)).toHaveLength(1);
      expect(page.body).not.toContain("style=");
    }),
  );

  it.effect("makes a new nonce for every response", () =>
    Effect.gen(function* () {
      const first = yield* served(true);
      const second = yield* served(true);

      expect(nonceOf(first.headers.get("content-security-policy"))).not.toBe(
        nonceOf(second.headers.get("content-security-policy")),
      );
    }),
  );

  it.effect("fetches nothing from anywhere", () =>
    Effect.gen(function* () {
      const page = yield* served(true);

      for (const reference of [
        "http:",
        "https:",
        "src=",
        "href=",
        "url(",
        "@import",
        "<link",
        "<img",
        "<iframe",
        "innerHTML",
      ]) {
        expect(page.body).not.toContain(reference);
      }
    }),
  );

  it.effect("labels every field, for password managers too", () =>
    Effect.gen(function* () {
      const page = yield* served(true);
      const inputs = page.body.match(/<input [^>]*>/g) ?? [];

      expect(inputs.length).toBeGreaterThan(0);
      for (const input of inputs) {
        const id = /id="([^"]+)"/.exec(input)?.[1];
        expect(page.body).toContain(`<label for="${id}">`);
        expect(input).toContain("autocomplete=");
      }
    }),
  );

  it.effect("with sign-in off, says there is nothing to sign in to", () =>
    Effect.gen(function* () {
      const page = yield* served(false);

      expect(page.status).toBe(200);
      expect(page.body).toContain("There is nothing to sign in to");
      expect(page.body).not.toContain("<script");
      expect(page.body).not.toContain("<form");
    }),
  );
});
