/**
 * What the control plane's Sign-up screen is told of the deployment: an
 * answer from an admin Worker that does not say whether sign-up is open,
 * as one deployed a moment before this field was, reads as closed, which
 * is what that Worker's deployment was.
 */
import { expect, test } from "bun:test";
import { Schema } from "effect";
import { SignUpMailing } from "../src/AdminApi.ts";

const decode = Schema.decodeUnknownSync(SignUpMailing);

test("an answer that does not say reads as closed, and one that does is kept", () => {
  expect(decode({ mail: true })).toEqual(
    new SignUpMailing({ mail: true, open: false }),
  );
  expect(decode({ mail: true, open: true })).toEqual(
    new SignUpMailing({ mail: true, open: true }),
  );
  expect(() => decode({ mail: true, open: "true" })).toThrow();
});
