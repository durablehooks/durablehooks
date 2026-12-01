/**
 * What `dh secrets` decides without the API: where a secret is read from
 * (never an argument), how long `--keep` keeps the old one, which secret
 * `roll` means, and how what the API answers is told to a person, never
 * with a source's secret in it.
 */
import { describe, expect, test } from "bun:test";
import {
  PreviousSecret,
  SecretSummary,
} from "@durablehooks/signatures/domain/SecretSummary";
import type { SourceVerify } from "@durablehooks/api/Sources";
import { DateTime, Option, Result } from "effect";
import * as SecretInput from "../src/SecretInput.ts";
import * as Secrets from "../src/Secrets.ts";

const failure = <A>(result: Result.Result<A, Secrets.SecretsUsage>) =>
  Result.isFailure(result) ? result.failure.message : undefined;

const at = (iso: string) => DateTime.makeUnsafe(iso);

describe("Secrets.keepSeconds", () => {
  test("none when absent, else a number and a unit, up to seven days", () => {
    expect(Secrets.keepSeconds(Option.none())).toEqual(Result.succeed(0));
    expect(Secrets.keepSeconds(Option.some("24h"))).toEqual(
      Result.succeed(86_400),
    );
    expect(Secrets.keepSeconds(Option.some("90m"))).toEqual(
      Result.succeed(5_400),
    );
    expect(Secrets.keepSeconds(Option.some("7d"))).toEqual(
      Result.succeed(604_800),
    );
  });

  test("refuses longer than seven days, and what is not a duration", () => {
    expect(failure(Secrets.keepSeconds(Option.some("8d")))).toBe(
      "--keep keeps the old secret 7 days at most. Got: 8d",
    );
    expect(failure(Secrets.keepSeconds(Option.some("169h")))).toBe(
      "--keep keeps the old secret 7 days at most. Got: 169h",
    );
    expect(failure(Secrets.keepSeconds(Option.some("a day")))).toBe(
      "--keep wants a number and a unit of s, m, h or d, such as 24h or 7d. Got: a day",
    );
  });
});

describe("Secrets.secretFrom", () => {
  const from = (dash?: string, fromEnv?: string) =>
    Secrets.secretFrom({
      source: "stripe",
      dash: Option.fromNullishOr(dash),
      fromEnv: Option.fromNullishOr(fromEnv),
    });

  test("asked for, by default", () => {
    expect(from()).toEqual(
      Result.succeed({ _tag: "Prompt", message: "stripe's secret" }),
    );
  });

  test("standard input with -, a variable with --from-env", () => {
    expect(from("-")).toEqual(Result.succeed({ _tag: "Stdin" }));
    expect(from(undefined, "STRIPE_SECRET")).toEqual(
      Result.succeed({ _tag: "Variable", name: "STRIPE_SECRET" }),
    );
  });

  test("never an argument, and never two ways at once", () => {
    expect(failure(from("whsec_typed_into_history"))).toContain(
      "never given as an argument",
    );
    expect(failure(from("whsec_typed_into_history"))).not.toContain(
      "whsec_typed_into_history",
    );
    expect(failure(from("-", "STRIPE_SECRET"))).toBe(
      "Give the secret one way: - or --from-env, not both.",
    );
  });
});

describe("SecretInput.fromStdin", () => {
  test("drops the line ending a file or echo leaves, and nothing else", () => {
    expect(SecretInput.fromStdin("whsec_abc\n")).toBe("whsec_abc");
    expect(SecretInput.fromStdin("whsec_abc\r\n")).toBe("whsec_abc");
    expect(SecretInput.fromStdin("whsec_abc")).toBe("whsec_abc");
    expect(SecretInput.fromStdin(" whsec_abc \n\n")).toBe(" whsec_abc \n");
  });
});

describe("Secrets.rollTarget", () => {
  test("a source by its argument, a destination by --destination", () => {
    expect(
      Secrets.rollTarget({
        source: Option.some("stripe"),
        destination: Option.none(),
      }),
    ).toEqual(Result.succeed({ _tag: "Source", name: "stripe" }));
    expect(
      Secrets.rollTarget({
        source: Option.none(),
        destination: Option.some("app"),
      }),
    ).toEqual(Result.succeed({ _tag: "Destination", name: "app" }));
  });

  test("one of the two, and not both", () => {
    expect(
      failure(
        Secrets.rollTarget({
          source: Option.none(),
          destination: Option.none(),
        }),
      ),
    ).toContain("Which secret?");
    expect(
      failure(
        Secrets.rollTarget({
          source: Option.some("stripe"),
          destination: Option.some("app"),
        }),
      ),
    ).toContain("not both at once");
  });
});

const stripe = new SecretSummary({
  kind: "source",
  name: "stripe",
  lastFour: "9f2c",
  setAt: at("2026-11-30T12:00:00Z"),
  setBy: "u_owner",
  previous: [
    new PreviousSecret({
      lastFour: "1111",
      setAt: at("2026-11-01T12:00:00Z"),
      setBy: "key_ci",
      acceptedUntil: at("2026-12-01T12:00:00Z"),
    }),
  ],
});

const app = new SecretSummary({
  kind: "destination",
  name: "app",
  lastFour: "ab12",
  setAt: at("2026-11-29T08:00:00Z"),
  setBy: "durablehooks",
  previous: [],
});

describe("what a person is told", () => {
  test("a source set, with the one kept beside it", () => {
    expect(Secrets.setLine(stripe)).toBe(
      "stripe now has the secret ending 9f2c; the one ending 1111 is accepted until 2026-12-01T12:00:00.000Z.",
    );
    expect(Secrets.setLine(app)).toBe("app now has the secret ending ab12.");
  });

  test("every secret, a line each, previous ones beneath", () => {
    expect(Secrets.listLines([stripe, app])).toBe(
      [
        "source       stripe  ending 9f2c  set 2026-11-30T12:00:00.000Z by u_owner",
        "                     ending 1111  accepted until 2026-12-01T12:00:00.000Z",
        "destination  app     ending ab12  set 2026-11-29T08:00:00.000Z by durablehooks",
      ].join("\n"),
    );
    expect(Secrets.listLines([])).toBe("This environment has no secrets set.");
  });

  test("a destination rolled, with or without the old one kept", () => {
    const now = at("2026-11-30T12:00:00Z");
    expect(Secrets.rolledDestination("app", 0, now)).toBe(
      "app has a new signing secret, and it is the only one: no older one is in force.",
    );
    expect(Secrets.rolledDestination("app", 86_400, now)).toBe(
      "app has a new signing secret. The old one stays in force beside it until 2026-12-01T12:00:00.000Z.",
    );
  });

  const stripeVerify: SourceVerify = {
    scheme: "stripe",
    pattern: "hmac",
    preset: {
      name: "stripe",
      title: "Stripe",
      secret: {
        label: "Signing secret",
        looksLike: "whsec_...",
        foundAt: "Developers, Webhooks",
      },
    },
    mode: "enforce",
    toleranceSeconds: 300,
    goesStale: true,
  };

  test("a preset's secret is asked for in its own words", () => {
    expect(Secrets.promptFor("stripe", stripeVerify)).toBe(
      "Stripe signing secret (whsec_...)",
    );
    expect(Secrets.promptFor("custom", { ...stripeVerify, preset: null })).toBe(
      "custom's secret",
    );
    expect(
      Secrets.secretFrom({
        source: "stripe",
        dash: Option.none(),
        fromEnv: Option.none(),
        verify: stripeVerify,
      }),
    ).toEqual(
      Result.succeed({
        _tag: "Prompt",
        message: "Stripe signing secret (whsec_...)",
      }),
    );
  });

  test("a source that verifies is told what it now verifies with", () => {
    expect(
      Secrets.setLine(
        new SecretSummary({ ...stripe, previous: [] }),
        stripeVerify,
      ),
    ).toBe("Set. stripe now verifies with the secret ending 9f2c.");
  });

  test("a source routing does not verify is told what to add", () => {
    expect(Secrets.notVerified("stripe")).toBe(
      [
        "Routing does not verify stripe, so its secret checks nothing yet. To verify its webhooks, add it to the config file's sources and run `dh apply`:",
        '  sources: { "stripe": { verify: "stripe" } },',
      ].join("\n"),
    );
    expect(Secrets.notVerified("billing")).toContain(
      'verify: "<stripe | github | shopify | standard-webhooks | svix | gitlab>"',
    );
    // A name with `-` is still a key the config file reads.
    expect(Secrets.notVerified("stripe-prod")).toContain(
      '  sources: { "stripe-prod": { verify: "<',
    );
  });

  test("the list says how each source verifies, and one with no secret", () => {
    expect(
      Secrets.listLines(
        [stripe, app],
        new Map([
          ["stripe", stripeVerify],
          [
            "github",
            { ...stripeVerify, mode: "report" as const, preset: null },
          ],
        ]),
      ),
    ).toBe(
      [
        "source       stripe  ending 9f2c  set 2026-11-30T12:00:00.000Z by u_owner  verifies as stripe",
        "                     ending 1111  accepted until 2026-12-01T12:00:00.000Z",
        "destination  app     ending ab12  set 2026-11-29T08:00:00.000Z by durablehooks",
        "source       github  no secret  verifies with an HMAC signature, in report mode: every webhook from it fails",
      ].join("\n"),
    );
  });
});
