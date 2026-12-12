/**
 * The registry: every preset is data, fills in its pattern's settings and
 * carries an example that verifies; each example agrees with the
 * provider's published one or with `node:crypto`, apart from the code
 * under test; and the Schema of a source's `verify` accepts each form a
 * config file may write and refuses the rest, naming what is wrong.
 */
import { describe, expect, test } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Option, Result, Schema } from "effect";
import { patterns } from "../src/domain/Patterns.ts";
import * as Presets from "../src/domain/Presets.ts";
import {
  at,
  check,
  keysOf,
  nodeHmac,
  schemeOf,
  whsecBytes,
} from "./support.ts";

const all = Object.entries(Presets.presets);

/** Every path in a value at which a function is found. */
const functionsIn = (
  value: unknown,
  path = "preset",
): ReadonlyArray<string> => {
  if (typeof value === "function") {
    return [path];
  }
  if (value === null || typeof value !== "object") {
    return [];
  }
  return Object.entries(value).flatMap(([key, inner]) =>
    functionsIn(inner, `${path}.${key}`),
  );
};

describe("every preset", () => {
  test("is listed under its own name", () => {
    for (const [name, preset] of all) {
      expect(preset.name).toBe(name);
    }
    expect(Presets.presetNames).toEqual([
      "stripe",
      "github",
      "shopify",
      "standard-webhooks",
      "svix",
      "gitlab",
      "polar",
    ]);
  });

  test("holds no function anywhere in it", () => {
    for (const [, preset] of all) {
      expect(functionsIn(preset)).toEqual([]);
    }
    // The walk does find one.
    expect(functionsIn({ hints: { NoMatch: () => "" } })).toEqual([
      "preset.hints.NoMatch",
    ]);
  });

  test("fills in its pattern's settings", () => {
    for (const [, preset] of all) {
      const decoded = Schema.decodeUnknownResult(
        patterns[preset.pattern].Settings,
      )(preset.settings);
      expect(Result.isSuccess(decoded)).toBe(true);
    }
  });

  test("tells a person what its secret is and where to find it", () => {
    for (const [, preset] of all) {
      expect(preset.title).not.toBe("");
      expect(preset.secret.label).not.toBe("");
      expect(preset.secret.looksLike).not.toBe("");
      expect(preset.secret.foundAt).not.toBe("");
      expect(preset.example.from).not.toBe("");
    }
  });

  for (const [name, preset] of all) {
    it.effect(
      `${name}: its example verifies, and fails with another secret`,
      () =>
        Effect.gen(function* () {
          const scheme = schemeOf(name);
          const request = {
            headers: preset.example.headers,
            body: preset.example.body,
          };
          const arrived = at(preset.example.at);
          const good = yield* check(
            scheme,
            request,
            keysOf(scheme, preset.example.secret),
            arrived,
          );
          expect(good.verdict._tag).toBe("Verified");
          const wrong = yield* check(
            scheme,
            request,
            keysOf(
              scheme,
              `whsec_${Buffer.from("another secret").toString("base64")}`,
            ),
            arrived,
          );
          expect(wrong.verdict).toMatchObject({ reason: { _tag: "NoMatch" } });
        }),
    );
  }
});

describe("what a scheme reads", () => {
  test("names every header its check reads, before any check has run", () => {
    expect(schemeOf("stripe").reads).toEqual(["stripe-signature"]);
    expect(schemeOf("standard-webhooks").reads).toEqual([
      "webhook-signature",
      "webhook-timestamp",
      "webhook-id",
    ]);
    expect(schemeOf("gitlab").reads).toEqual(["x-gitlab-token"]);
    expect(schemeOf({ as: "basic" }).reads).toEqual(["authorization"]);
    // Each is a header its provider's example carries.
    for (const [name, preset] of all) {
      for (const header of schemeOf(name as Presets.PresetName).reads) {
        expect(Object.keys(preset.example.headers)).toContain(header);
      }
    }
  });
});

describe("the examples, checked apart from the code", () => {
  test("GitHub's is the one its documentation publishes", () => {
    const { example } = Presets.presets.github;
    expect(example.secret).toBe("It's a Secret to Everybody");
    expect(example.body).toBe("Hello, World!");
    expect(example.headers["x-hub-signature-256"]).toBe(
      "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17",
    );
    expect(nodeHmac("sha256", example.secret, example.body, "hex")).toBe(
      "757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17",
    );
  });

  test("Standard Webhooks' and Svix's are the specification's", () => {
    for (const [preset, prefix] of [
      [Presets.presets.polar, "webhook"],
      [Presets.presets["standard-webhooks"], "webhook"],
      [Presets.presets.svix, "svix"],
    ] as const) {
      const { example } = preset;
      expect(example.secret).toBe("whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw");
      expect(example.headers[`${prefix}-id`]).toBe(
        "msg_p5jXN8AQM9LWM0D4loKWxJek",
      );
      expect(example.headers[`${prefix}-timestamp`]).toBe("1614265330");
      expect(example.body).toBe('{"test": 2432232314}');
      expect(example.headers[`${prefix}-signature`]).toBe(
        "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
      );
      expect(
        nodeHmac(
          "sha256",
          whsecBytes(example.secret),
          `msg_p5jXN8AQM9LWM0D4loKWxJek.1614265330.${example.body}`,
          "base64",
        ),
      ).toBe("g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
    }
  });

  test("Stripe's is what Stripe would compute", () => {
    const { example } = Presets.presets.stripe;
    const [, t, v1] =
      /^t=(\d+),v1=([0-9a-f]+)$/.exec(
        example.headers["stripe-signature"] ?? "",
      ) ?? [];
    expect(v1).toBe(
      nodeHmac("sha256", example.secret, `${t}.${example.body}`, "hex"),
    );
    // Within Stripe's five minutes of when it is taken to have arrived.
    const arrived = DateTime.toEpochMillis(at(example.at)) / 1000;
    expect(Math.abs(arrived - Number(t))).toBeLessThanOrEqual(300);
  });

  test("Shopify's is what Shopify would compute", () => {
    const { example } = Presets.presets.shopify;
    expect(example.headers["x-shopify-hmac-sha256"]).toBe(
      nodeHmac("sha256", example.secret, example.body, "base64"),
    );
  });

  test("GitLab's carries the token as typed", () => {
    const { example } = Presets.presets.gitlab;
    expect(example.headers["x-gitlab-token"]).toBe(example.secret);
  });
});

describe("a source's verify", () => {
  const decode = Schema.decodeUnknownResult(Presets.Verify);
  const refusal = (value: unknown): string => {
    const decoded = decode(value);
    if (Result.isSuccess(decoded)) {
      throw new Error(`accepted ${JSON.stringify(value)}`);
    }
    return decoded.failure.message;
  };

  test("is a preset's name, which enforces", () => {
    const scheme = schemeOf("github");
    expect(scheme.name).toBe("github");
    expect(scheme.pattern).toBe("hmac");
    expect(scheme.mode).toBe("enforce");
    expect(Option.map(scheme.preset, (preset) => preset.title)).toEqual(
      Option.some("GitHub"),
    );
  });

  test("is a preset with a mode and a tolerance", () => {
    const scheme = schemeOf({
      as: "stripe",
      mode: "report",
      toleranceSeconds: 600,
    });
    expect(scheme.mode).toBe("report");
    expect(scheme.settings).toMatchObject({
      timestamp: { toleranceSeconds: 600 },
    });
    // The registry's preset is left as it was.
    expect(Presets.presets.stripe.settings).toMatchObject({
      timestamp: { toleranceSeconds: 300 },
    });
  });

  test("is a pattern written out, with no preset", () => {
    const hmac = schemeOf({
      as: "hmac",
      algorithm: "sha256",
      encoding: "base64",
      signature: { header: "x-signature", prefix: "v1=" },
      signed: ["body"],
    });
    expect(hmac.name).toBe("hmac");
    expect(Option.isNone(hmac.preset)).toBe(true);
    expect(hmac.settings).not.toHaveProperty("as");
    expect(
      schemeOf({ as: "token", header: "x-token", mode: "report" }).mode,
    ).toBe("report");
    expect(schemeOf({ as: "basic" }).pattern).toBe("basic");
  });

  test("refuses an unknown preset, listing the presets", () => {
    expect(refusal("strpe")).toBe(
      'Expected "stripe" | "github" | "shopify" | "standard-webhooks" | "svix" | "gitlab" | "polar"',
    );
    expect(refusal({ as: "strpe" })).toContain(
      '"stripe", "github", "shopify", "standard-webhooks", "svix", "gitlab", "polar"',
    );
  });

  test("refuses a pattern with settings missing, naming the setting", () => {
    expect(refusal({ as: "hmac", algorithm: "sha256" })).toBe(
      'Missing key\n  at ["encoding"]',
    );
    expect(refusal({ as: "token" })).toBe('Missing key\n  at ["header"]');
  });

  test("refuses settings that say nothing, or contradict themselves", () => {
    const hmac = {
      as: "hmac",
      algorithm: "sha256",
      encoding: "hex",
      signature: { header: "x-signature" },
    };
    expect(
      refusal({
        ...hmac,
        signature: { header: "X-Signature" },
        signed: ["body"],
      }),
    ).toContain("a header name in lower case");
    expect(refusal({ ...hmac, signed: [{ literal: "x" }] })).toContain(
      'what is signed must include "body"',
    );
    expect(refusal({ ...hmac, signed: ["timestamp", "body"] })).toContain(
      '"timestamp" is signed, so where it is read from must be given as timestamp',
    );
    expect(
      refusal({
        ...hmac,
        timestamp: { header: "x-timestamp", toleranceSeconds: 60 },
        signed: ["body"],
      }),
    ).toContain("timestamp is read, so it must be signed");
    expect(
      refusal({
        ...hmac,
        timestamp: { header: "x-signature", toleranceSeconds: 60 },
        signed: ["timestamp", "body"],
      }),
    ).toContain("x-signature is read for more than one value");
    // Two values from one field: `sign` would write the field twice, and
    // `verify` refuses a header with a field twice.
    expect(
      refusal({
        ...hmac,
        signature: { header: "x-meta", field: "v1" },
        timestamp: { header: "x-meta", field: "t", toleranceSeconds: 60 },
        id: { header: "x-meta", field: "t" },
        signed: ["id", "timestamp", "body"],
      }),
    ).toContain("x-meta's field t is read for more than one value");
    // Stripe's layout, a field each, is fine.
    expect(
      Result.isSuccess(
        decode({
          ...hmac,
          signature: { header: "x-meta", field: "v1" },
          timestamp: { header: "x-meta", field: "t", toleranceSeconds: 60 },
          signed: ["timestamp", "body"],
        }),
      ),
    ).toBe(true);
    expect(refusal({ ...hmac, algorithm: "md5", signed: ["body"] })).toContain(
      'Expected "sha1" | "sha256" | "sha512"',
    );
  });

  test("refuses a tolerance for a preset that signs no timestamp", () => {
    expect(refusal({ as: "github", toleranceSeconds: 60 })).toBe(
      'github signs no timestamp, so it has no tolerance to set\n  at ["toleranceSeconds"]',
    );
    expect(refusal({ as: "stripe", toleranceSeconds: 0 })).toContain(
      "a whole number of seconds, at least 1",
    );
  });

  test("refuses an unknown mode", () => {
    expect(refusal({ as: "stripe", mode: "loud" })).toBe(
      'Expected "enforce" | "report"\n  at ["mode"]',
    );
  });
});
