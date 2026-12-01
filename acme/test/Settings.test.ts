/**
 * What Acme refuses to start with: a key it would send in the clear, a
 * budget of fetches a tick could never send with, and a Slack webhook that
 * is not Slack's.
 */
import { describe, expect, test } from "bun:test";
import { Result, Schema } from "effect";
import {
  FetchBudgetFromString,
  minimumFetchBudget,
} from "../src/application/Budget.ts";
import { refusal, slackRefusal } from "../src/application/Settings.ts";

describe("the API's address", () => {
  test("with a key, https, or plain http to this machine only", () => {
    expect(refusal("https://api.durablehooks.workers.dev", true)).toBeNull();
    expect(refusal("http://localhost:4701", true)).toBeNull();
    expect(refusal("http://127.0.0.1:4701", true)).toBeNull();
    expect(refusal("http://api.durablehooks.workers.dev", true)).toContain(
      "must be https when ACME_API_KEY is set",
    );
  });

  test("with no key, any http or https address", () => {
    expect(refusal("http://api.example.test", false)).toBeNull();
    expect(refusal("ftp://api.example.test", false)).toContain(
      "must be http or https",
    );
    expect(refusal("not a url", false)).toContain("is not an address");
  });
});

describe("the budget of fetches", () => {
  const decode = Schema.decodeUnknownResult(FetchBudgetFromString);

  test("at least enough to confirm the routing, learn where to send, and send", () => {
    expect(Result.isSuccess(decode(String(minimumFetchBudget)))).toBe(true);
    expect(Result.isSuccess(decode("40"))).toBe(true);
    for (const refused of ["0", "1", String(minimumFetchBudget - 1), "2.5"]) {
      expect(Result.isFailure(decode(refused))).toBe(true);
    }
  });
});

describe("the Slack webhook", () => {
  test("Slack's own, or plain http to this machine", () => {
    expect(
      slackRefusal("https://hooks.slack.com/services/T000/B000/abc"),
    ).toBeNull();
    expect(slackRefusal("http://127.0.0.1:4567/services/x")).toBeNull();
    expect(slackRefusal("http://localhost:4567/services/x")).toBeNull();
  });

  test("anything else, without repeating the address", () => {
    for (const refused of [
      "http://hooks.slack.com/services/T000/B000/abc",
      "https://example.com/services/T000/B000/abc",
      "https://user:pass@hooks.slack.com/services/T000/B000/abc",
      "not a url /services/T000/B000/abc",
    ]) {
      const reason = slackRefusal(refused);
      expect(reason).toContain("ACME_SLACK_WEBHOOK_URL");
      expect(reason).not.toContain("B000");
    }
  });
});
