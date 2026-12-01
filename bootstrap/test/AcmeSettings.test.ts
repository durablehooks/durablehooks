/**
 * What Acme's bootstrap is told: checked before anything is planned, so a
 * mistyped setting stops the run and never becomes what CI deploys with.
 * The Slack webhook is optional, Slack's own or refused, and never
 * repeated in the refusal.
 */
import { describe, expect, test } from "bun:test";
import { Option, Redacted, Result } from "effect";
import * as AcmeSettings from "../src/AcmeSettings.ts";

const good = {
  apiUrl: "https://api.example.test",
  environmentId: "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
  apiKey: "dh_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG",
  acmeUrl: "https://acme.someone.workers.dev",
};

const refused = (given: typeof good): boolean =>
  Result.isFailure(AcmeSettings.decode(given));

describe("Acme's bootstrap settings", () => {
  test("takes the four, with each origin as an origin alone", () => {
    const decoded = AcmeSettings.decode({
      ...good,
      apiUrl: "https://api.example.test/",
      acmeUrl: "https://acme.someone.workers.dev/",
    });
    if (Result.isFailure(decoded)) {
      throw new Error(decoded.failure.message);
    }
    expect(decoded.success.apiUrl).toBe("https://api.example.test");
    expect(decoded.success.acmeUrl).toBe("https://acme.someone.workers.dev");
    expect(decoded.success.environmentId).toBe(good.environmentId);
    expect(Redacted.value(decoded.success.apiKey)).toBe(good.apiKey);
  });

  test("never shows the key when it is printed", () => {
    const decoded = AcmeSettings.decode(good);
    if (Result.isFailure(decoded)) {
      throw new Error(decoded.failure.message);
    }
    expect(JSON.stringify(decoded.success)).not.toContain(good.apiKey);
  });

  test("refuses each one left out", () => {
    for (const name of Object.keys(good) as Array<keyof typeof good>) {
      expect(refused({ ...good, [name]: "" })).toBe(true);
    }
  });

  test("refuses an address that is not an https origin alone", () => {
    for (const address of [
      "http://api.example.test",
      "api.example.test",
      "https://api.example.test/v1",
      "https://api.example.test/?x=1",
      "https://user:pass@api.example.test",
    ]) {
      expect(refused({ ...good, apiUrl: address })).toBe(true);
      expect(refused({ ...good, acmeUrl: address })).toBe(true);
    }
  });

  test("refuses an environment or a key that is not shaped like one", () => {
    expect(refused({ ...good, environmentId: "canary" })).toBe(true);
    expect(refused({ ...good, environmentId: "env_short" })).toBe(true);
    expect(refused({ ...good, apiKey: "sk_live_abcdefghijklmnop" })).toBe(true);
    expect(refused({ ...good, apiKey: "dh_short" })).toBe(true);
  });

  test("names each setting as the workflow and Acme read it", () => {
    expect(AcmeSettings.names).toEqual({
      apiUrl: "ACME_API_URL",
      environmentId: "ACME_ENVIRONMENT_ID",
      apiKey: "ACME_API_KEY",
      acmeUrl: "ACME_URL",
    });
  });
});

describe("Acme's Slack webhook", () => {
  const hook = "https://hooks.slack.com/services/T000/B000/abcdef";

  test("none, or empty, is no Slack", () => {
    for (const given of [undefined, "", "  "]) {
      expect(AcmeSettings.decodeSlack(given)).toEqual(
        Result.succeed(Option.none()),
      );
    }
  });

  test("takes Slack's own, kept redacted", () => {
    const decoded = AcmeSettings.decodeSlack(` ${hook} `);
    if (Result.isFailure(decoded)) {
      throw new Error(decoded.failure);
    }
    expect(Option.map(decoded.success, Redacted.value)).toEqual(
      Option.some(hook),
    );
    expect(JSON.stringify(decoded.success)).not.toContain("abcdef");
  });

  test("refuses anything else, a local stand-in included, without repeating it", () => {
    for (const given of [
      "http://127.0.0.1:4567/services/T000/B000/abcdef",
      "http://hooks.slack.com/services/T000/B000/abcdef",
      "https://example.com/services/T000/B000/abcdef",
      "https://hooks.slack.com.evil.example/services/T000/B000/abcdef",
      "https://user:pass@hooks.slack.com/services/T000/B000/abcdef",
      "not an address abcdef",
      // Slack's host, but no channel's webhook.
      "https://hooks.slack.com/",
      "https://hooks.slack.com/services/T000/B000/",
      "https://hooks.slack.com/abcdef",
      "https://hooks.slack.com/services/T000/B000/abcdef/more",
    ]) {
      const decoded = AcmeSettings.decodeSlack(given);
      expect(Result.isFailure(decoded)).toBe(true);
      const reason = Result.isFailure(decoded) ? decoded.failure : "";
      expect(reason).toContain("ACME_SLACK_WEBHOOK_URL");
      expect(reason).not.toContain("abcdef");
    }
  });
});
