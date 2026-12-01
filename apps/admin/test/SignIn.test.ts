/** Which sign-in endpoints the admin origin passes on, and its guard. */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Option } from "effect";
import * as SameOrigin from "../src/SameOrigin.ts";
import * as SignIn from "../src/SignIn.ts";

describe("SignIn", () => {
  it.effect(
    "passes on exactly sign-in, sign-out, the session and a passkey's sign-in",
    () =>
      Effect.sync(() => {
        expect(SignIn.route("POST", "/api/auth/sign-in/email")).toEqual(
          Option.some("sign-in"),
        );
        expect(SignIn.route("POST", "/api/auth/sign-out")).toEqual(
          Option.some("sign-out"),
        );
        expect(SignIn.route("GET", "/api/auth/get-session")).toEqual(
          Option.some("session"),
        );
        expect(
          SignIn.route(
            "GET",
            "/api/auth/passkey/generate-authenticate-options",
          ),
        ).toEqual(Option.some("passkey-challenge"));
        expect(
          SignIn.route("POST", "/api/auth/passkey/verify-authentication"),
        ).toEqual(Option.some("passkey-sign-in"));
        for (const [method, path] of [
          ["POST", "/api/auth/sign-up/email"],
          ["POST", "/api/auth/organization/create"],
          ["POST", "/api/auth/device/code"],
          ["GET", "/api/auth/device"],
          ["GET", "/api/auth/sign-in/email"],
          ["POST", "/api/auth/get-session"],
          ["POST", "/api/auth/sign-in/email/"],
          // Adding, listing, renaming and removing a passkey are the
          // dashboard's, on the web origin.
          ["GET", "/api/auth/passkey/generate-register-options"],
          ["POST", "/api/auth/passkey/verify-registration"],
          ["GET", "/api/auth/passkey/list-user-passkeys"],
          ["POST", "/api/auth/passkey/update-passkey"],
          ["POST", "/api/auth/passkey/delete-passkey"],
          ["POST", "/api/auth/passkey/generate-authenticate-options"],
          ["GET", "/api/auth/passkey/verify-authentication"],
        ] as const) {
          expect(SignIn.route(method, path)).toEqual(Option.none());
        }
      }),
  );

  it.effect("reads the address a sign-in gives, or none", () =>
    Effect.sync(() => {
      expect(
        SignIn.emailOf('{"email":"operator@example.test","password":"x"}'),
      ).toEqual(Option.some("operator@example.test"));
      for (const body of ["", "email=operator@example.test", "{}", "null"]) {
        expect(SignIn.emailOf(body)).toEqual(Option.none());
      }
    }),
  );
});

describe("SameOrigin", () => {
  const self = "http://localhost:4403/";

  it.effect("lets anything read, from anywhere", () =>
    Effect.sync(() => {
      for (const method of ["GET", "HEAD", "OPTIONS"]) {
        expect(
          SameOrigin.allowed({ method, origin: "https://evil.example", self }),
        ).toBe(true);
      }
    }),
  );

  it.effect("lets a change through only from its own origin", () =>
    Effect.sync(() => {
      const allowed = (method: string, origin: string | undefined) =>
        SameOrigin.allowed({ method, origin, self });

      expect(allowed("POST", "http://localhost:4403")).toBe(true);
      expect(allowed("POST", "http://localhost:4402")).toBe(false);
      expect(allowed("DELETE", "https://evil.example")).toBe(false);
      expect(allowed("PUT", undefined)).toBe(false);
      expect(allowed("POST", "null")).toBe(false);
      expect(
        SameOrigin.allowed({
          method: "POST",
          origin: "http://localhost:4403",
          self: undefined,
        }),
      ).toBe(false);
    }),
  );
});
