/**
 * The two patterns whose secret is sent as it is: a token in a header
 * (GitLab's) and basic authentication. Every reason each fails for,
 * previous secrets, and `sign` round-tripping with `verify`.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Result } from "effect";
import * as SigningSecret from "../src/domain/SigningSecret.ts";
import {
  atSeconds,
  check,
  keysOf,
  outcome,
  schemeOf,
  sign,
  stepsOf,
} from "./support.ts";

const body = '{"object_kind":"push"}';
const now = atSeconds(1_750_000_000);

describe("token", () => {
  const gitlab = schemeOf("gitlab");
  const secret = "gitlab-token-current";
  const previous = "gitlab-token-previous";

  it.effect("matches the token, and names the secret it matched", () =>
    Effect.gen(function* () {
      const checked = yield* check(
        gitlab,
        { headers: { "x-gitlab-token": secret }, body },
        keysOf(gitlab, secret, previous),
        now,
      );
      expect(stepsOf(checked)).toEqual([
        "HeaderFound:ok",
        "HeaderRead:ok",
        "SignatureMatched:ok",
      ]);
      expect(checked.verdict).toMatchObject({
        key: { lastFour: "rent", standing: "current" },
      });
    }),
  );

  it.effect("matches a previous secret", () =>
    Effect.gen(function* () {
      const checked = yield* check(
        gitlab,
        { headers: { "x-gitlab-token": previous }, body },
        keysOf(gitlab, secret, previous),
        now,
      );
      expect(checked.verdict).toMatchObject({
        key: { standing: "previous" },
      });
    }),
  );

  it.effect("fails a wrong token, a prefix of it, and one longer", () =>
    Effect.gen(function* () {
      for (const token of [
        "nope",
        secret.slice(0, -1),
        `${secret}x`,
        `${secret}\u0000`,
      ]) {
        const checked = yield* check(
          gitlab,
          { headers: { "x-gitlab-token": token }, body },
          keysOf(gitlab, secret),
          now,
        );
        expect(checked.verdict).toMatchObject({
          reason: { _tag: "NoMatch", compared: "token" },
        });
      }
    }),
  );

  it.effect("fails a missing header and an empty one", () =>
    Effect.gen(function* () {
      const missing = yield* check(
        gitlab,
        { headers: {}, body },
        keysOf(gitlab, secret),
        now,
      );
      expect(missing.verdict).toMatchObject({
        reason: { _tag: "MissingHeader", header: "x-gitlab-token" },
      });
      const empty = yield* check(
        gitlab,
        { headers: { "x-gitlab-token": "" }, body },
        keysOf(gitlab, secret),
        now,
      );
      expect(empty.verdict).toMatchObject({
        reason: { _tag: "MalformedHeader", problem: "it is empty" },
      });
    }),
  );

  it.effect("signs with the current secret, which verifies", () =>
    Effect.gen(function* () {
      const keys = keysOf(gitlab, secret, previous);
      const headers = yield* sign(gitlab, { headers: {}, body }, keys, now);
      expect(headers).toEqual({ "x-gitlab-token": secret });
      expect(outcome(yield* check(gitlab, { headers, body }, keys, now))).toBe(
        "Verified",
      );
      expect(gitlab.goesStale).toBe(false);
    }),
  );

  it.effect("a token in a header of one's own choosing", () =>
    Effect.gen(function* () {
      const custom = schemeOf({ as: "token", header: "x-webhook-token" });
      const checked = yield* check(
        custom,
        { headers: { "x-webhook-token": secret }, body },
        keysOf(custom, secret),
        now,
      );
      expect(outcome(checked)).toBe("Verified");
    }),
  );
});

describe("basic", () => {
  const basic = schemeOf({ as: "basic" });
  const secret = "hooks:correct horse battery";
  const previous = "hooks:old password";
  const authorization = (credentials: string) =>
    `Basic ${Buffer.from(credentials).toString("base64")}`;

  it.effect("matches the credentials", () =>
    Effect.gen(function* () {
      for (const credentials of [secret, previous]) {
        const checked = yield* check(
          basic,
          { headers: { authorization: authorization(credentials) }, body },
          keysOf(basic, secret, previous),
          now,
        );
        expect(outcome(checked)).toBe("Verified");
      }
    }),
  );

  it.effect("reads the scheme's name in any case", () =>
    Effect.gen(function* () {
      const checked = yield* check(
        basic,
        {
          headers: {
            authorization: authorization(secret).replace("Basic", "basic"),
          },
          body,
        },
        keysOf(basic, secret),
        now,
      );
      expect(outcome(checked)).toBe("Verified");
    }),
  );

  it.effect("fails each way a header can be wrong", () =>
    Effect.gen(function* () {
      const cases = [
        [{}, "MissingHeader"],
        [{ authorization: "Bearer abc" }, "MalformedHeader"],
        [{ authorization: "Basic @@@" }, "MalformedHeader"],
        [{ authorization: authorization("no colon") }, "MalformedHeader"],
        [{ authorization: authorization("hooks:wrong") }, "NoMatch"],
      ] as const;
      for (const [headers, reason] of cases) {
        const checked = yield* check(
          basic,
          { headers, body },
          keysOf(basic, secret),
          now,
        );
        expect(outcome(checked)).toBe(reason);
      }
    }),
  );

  it.effect("refuses a secret that is not user:password", () =>
    Effect.sync(() => {
      expect(
        Result.isFailure(basic.key(SigningSecret.make("no colon"), "current")),
      ).toBe(true);
    }),
  );

  it.effect("signs with the current secret, which verifies", () =>
    Effect.gen(function* () {
      const keys = keysOf(basic, secret, previous);
      const headers = yield* sign(basic, { headers: {}, body }, keys, now);
      expect(headers).toEqual({ authorization: authorization(secret) });
      expect(outcome(yield* check(basic, { headers, body }, keys, now))).toBe(
        "Verified",
      );
    }),
  );
});
