import { describe, expect, test } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Option, Redacted, Result } from "effect";
import type { Stored } from "../src/Credentials.ts";
import * as Target from "../src/Target.ts";

const local = "http://localhost:4401";
const hosted = "https://api.example.com";
const other = "https://other.example.com";
const production = EnvironmentId.make("env_01M8F0TE5CYABT9AWXMDS4RYV2");
const staging = EnvironmentId.make("env_01M8F0TT4NB72V0026GQP679MB");
const key = Redacted.make("dh_secret");

const nothing: Target.Inputs = {
  apiUrl: Option.none(),
  local: false,
  apiKey: Option.none(),
  environment: Option.none(),
};

const owner = { token: "session-token", email: "owner@example.com" };
const empty: Stored = { sessions: {} };
const signedIn: Stored = {
  current: hosted,
  sessions: { [hosted]: { ...owner, environment: production } },
};
const unselected: Stored = { current: hosted, sessions: { [hosted]: owner } };
const backHome: Stored = {
  sessions: { [hosted]: { ...owner, environment: production } },
};

/** The parts of a target a case is about, as plain values. */
const summary = (result: Result.Result<Target.Target, Target.TargetUnclear>) =>
  Result.match(result, {
    onFailure: (error) => ({ error: error.message }),
    onSuccess: (target) => ({
      api: target.api.url,
      local: target.api.local,
      credential: target.credential._tag,
      environment:
        "id" in target.environment
          ? `${target.environment._tag} ${target.environment.id}`
          : target.environment._tag,
    }),
  });

describe("Target.resolve", () => {
  const cases: ReadonlyArray<
    readonly [
      string,
      Partial<Target.Inputs>,
      Stored,
      ReturnType<typeof summary>,
    ]
  > = [
    [
      "nothing given and nothing stored: the local stack",
      {},
      empty,
      { api: local, local: true, credential: "None", environment: "Local" },
    ],
    [
      "after login: the current API, its session and its environment",
      {},
      signedIn,
      {
        api: hosted,
        local: false,
        credential: "Session",
        environment: `Selected ${production}`,
      },
    ],
    [
      "after login with nothing selected: an error to come",
      {},
      unselected,
      {
        api: hosted,
        local: false,
        credential: "Session",
        environment: "Unselected",
      },
    ],
    [
      "--local: the local stack, whatever is current",
      { local: true },
      signedIn,
      { api: local, local: true, credential: "None", environment: "Local" },
    ],
    [
      "after `dh use local`: the local stack, with the session kept",
      {},
      backHome,
      { api: local, local: true, credential: "None", environment: "Local" },
    ],
    [
      "--api-url: that API, with its own session",
      { apiUrl: Option.some(`${hosted}/`) },
      backHome,
      {
        api: hosted,
        local: false,
        credential: "Session",
        environment: `Selected ${production}`,
      },
    ],
    [
      "--api-url without a session: no credential, nothing selected",
      { apiUrl: Option.some(other) },
      signedIn,
      {
        api: other,
        local: false,
        credential: "None",
        environment: "Unselected",
      },
    ],
    [
      "--api-url naming the local stack is the local stack",
      { apiUrl: Option.some(local) },
      signedIn,
      { api: local, local: true, credential: "None", environment: "Local" },
    ],
    [
      "--api-key: the key, in its own environment",
      { apiKey: Option.some(key) },
      signedIn,
      {
        api: hosted,
        local: false,
        credential: "ApiKey",
        environment: "OfKey",
      },
    ],
    [
      "--environment beats the key's own",
      { apiKey: Option.some(key), environment: Option.some(staging) },
      signedIn,
      {
        api: hosted,
        local: false,
        credential: "ApiKey",
        environment: `Named ${staging}`,
      },
    ],
    [
      "--environment beats the selected one",
      { environment: Option.some(staging) },
      signedIn,
      {
        api: hosted,
        local: false,
        credential: "Session",
        environment: `Named ${staging}`,
      },
    ],
    [
      "--environment on the local stack",
      { local: true, environment: Option.some(staging) },
      empty,
      {
        api: local,
        local: true,
        credential: "None",
        environment: `Named ${staging}`,
      },
    ],
    [
      "a session on the local stack with nothing selected: the local environment",
      {},
      { current: local, sessions: { [local]: owner } },
      { api: local, local: true, credential: "Session", environment: "Local" },
    ],
    [
      "--local and --api-url together",
      { local: true, apiUrl: Option.some(hosted) },
      empty,
      {
        error:
          "--local and --api-url (or DURABLEHOOKS_API_URL) name different APIs. Give one of them.",
      },
    ],
  ];

  for (const [name, given, stored, expected] of cases) {
    test(name, () => {
      expect(
        summary(Target.resolve({ ...nothing, ...given }, stored, local)),
      ).toEqual(expected);
    });
  }
});

describe("Target.remembered", () => {
  const cases: ReadonlyArray<
    readonly [string, Partial<Target.Inputs>, Stored, string | undefined]
  > = [
    ["the current API", {}, signedIn, hosted],
    ["after `dh use local`, the only session's API", {}, backHome, hosted],
    [
      "with several sessions and none current, nothing",
      {},
      { sessions: { [hosted]: owner, [other]: owner } },
      undefined,
    ],
    ["with nothing stored, nothing", {}, empty, undefined],
    ["--api-url first", { apiUrl: Option.some(other) }, signedIn, other],
    ["--local first", { local: true }, signedIn, local],
  ];

  for (const [name, given, stored, expected] of cases) {
    test(name, () => {
      const result = Target.remembered({ ...nothing, ...given }, stored, local);
      expect(
        Result.map(result, (api) =>
          Option.getOrUndefined(Option.map(api, (found) => found.url)),
        ),
      ).toEqual(Result.succeed(expected));
    });
  }
});

describe("Target.ingest", () => {
  const localIngest = "http://localhost:4400";
  const cases: ReadonlyArray<
    readonly [string, Option.Option<string>, Target.Api, string | undefined]
  > = [
    [
      "the local stack's, for the local API",
      Option.none(),
      { url: local, local: true },
      localIngest,
    ],
    [
      "none for a hosted API, which does not say where its ingest is",
      Option.none(),
      { url: hosted, local: false },
      undefined,
    ],
    [
      "--ingest-url first, without its trailing slash",
      Option.some("https://ingest.example.com/"),
      { url: hosted, local: false },
      "https://ingest.example.com",
    ],
    [
      "--ingest-url first on the local API too",
      Option.some("http://localhost:4600"),
      { url: local, local: true },
      "http://localhost:4600",
    ],
  ];

  for (const [name, given, where, expected] of cases) {
    test(name, () => {
      expect(
        Option.getOrUndefined(Target.ingest(given, where, localIngest)),
      ).toBe(expected);
    });
  }
});
