import { describe, expect, test } from "bun:test";
import {
  EnvironmentId,
  local as localEnvironment,
} from "@durablehooks/kernel/EnvironmentId";
import { ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import {
  Anyone,
  KeyHolder,
  type Principal,
  SignedInUser,
} from "@durablehooks/tenancy/domain/Principal";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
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
      "--api-url with trailing slashes is the same API, kept without them",
      { apiUrl: Option.some(`${hosted}//`) },
      signedIn,
      {
        api: hosted,
        local: false,
        credential: "Session",
        environment: `Selected ${production}`,
      },
    ],
    [
      "127.0.0.1 on the local port is the local stack, kept by the address given",
      { apiUrl: Option.some("http://127.0.0.1:4401") },
      empty,
      {
        api: "http://127.0.0.1:4401",
        local: true,
        credential: "None",
        environment: "Local",
      },
    ],
    [
      "[::1] on the local port is the local stack too",
      { apiUrl: Option.some("http://[::1]:4401/") },
      empty,
      {
        api: "http://[::1]:4401",
        local: true,
        credential: "None",
        environment: "Local",
      },
    ],
    [
      "localhost on another port is not the local stack",
      { apiUrl: Option.some("http://localhost:4501") },
      empty,
      {
        api: "http://localhost:4501",
        local: false,
        credential: "None",
        environment: "Unselected",
      },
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
    [
      "--api-url without its slash",
      { apiUrl: Option.some(`${other}/`) },
      empty,
      other,
    ],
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

describe("Target.remembered refuses", () => {
  test("--local beside --api-url, as resolve does", () => {
    const result = Target.remembered(
      { local: true, apiUrl: Option.some(hosted) },
      signedIn,
      local,
    );
    expect(Result.isFailure(result)).toBe(true);
  });
});

describe("Target.isLocal", () => {
  const cases: ReadonlyArray<readonly [string, boolean]> = [
    [local, true],
    [`${local}/`, true],
    ["http://127.0.0.1:4401", true],
    ["http://[::1]:4401", true],
    ["https://localhost:4401", false],
    ["http://localhost:4402", false],
    ["http://localhost:4401/elsewhere", false],
    ["http://example.com:4401", false],
    ["not an address", false],
  ];
  for (const [url, expected] of cases) {
    test(`${url}: ${expected ? "local" : "not local"}`, () => {
      expect(Target.isLocal(url, local)).toBe(expected);
    });
  }
});

describe("Target.keyEnvironment", () => {
  const keyId = ApiKeyId.make("key_01M8F0TE5CYABT9AWXMDS4RYV2");
  const holder = new KeyHolder({ keyId, environmentId: staging });
  const target = (apiUrl: string): Target.Target =>
    Result.getOrThrow(
      Target.resolve(
        { ...nothing, apiUrl: Option.some(apiUrl), apiKey: Option.some(key) },
        empty,
        local,
      ),
    );
  const cases: ReadonlyArray<
    readonly [string, string, Principal, string | { error: string }]
  > = [
    ["a key holder: the key's own environment", hosted, holder, staging],
    [
      "the local stack takes a key as anyone: the local environment",
      local,
      new Anyone({}),
      localEnvironment,
    ],
    [
      "a hosted API that takes it as anyone else: none",
      hosted,
      new SignedInUser({ userId: UserId.make("user_1") }),
      {
        error: `You are not signed in to ${hosted}.\nSign in with \`dh login\`, or give a key with --api-key.`,
      },
    ],
  ];
  for (const [name, apiUrl, who, expected] of cases) {
    test(name, () => {
      expect(
        Result.match(Target.keyEnvironment(target(apiUrl), who), {
          onSuccess: (id): string | { error: string } => id,
          onFailure: (error) => ({ error: error.message }),
        }),
      ).toEqual(expected);
    });
  }
});
