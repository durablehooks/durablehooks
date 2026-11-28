/**
 * Where a command goes: which API, with which credential, in which
 * environment. Flags and environment variables are read first, then what
 * `dh` remembers, then the local stack.
 *
 * - **API**: `--api-url` (or `DURABLEHOOKS_API_URL`), else `--local`, else
 *   the current API, else the local stack. `--local` beside an address is a
 *   usage error, since the two name different APIs.
 * - **Credential**: `--api-key` (or `DURABLEHOOKS_API_KEY`), else the session
 *   stored for that API, else none.
 * - **Environment**: `--environment` (or `DURABLEHOOKS_ENVIRONMENT`), else an
 *   API key's own, else the one selected for the session, else the local
 *   environment, but only on the local stack. A hosted API with nothing
 *   selected is an error that says to run `dh use`.
 *
 * The local stack is the API at the address `bun run dev` serves, by any
 * name for this machine: `localhost`, `127.0.0.1` and `[::1]` on the same
 * port are the same server. Sessions are still kept by the address given.
 *
 * Where ingest is served is not decided here, or by anything a command is
 * told: it is part of the API's answer (`GET /v1/addresses`), so it is
 * always the ingest of the API chosen above.
 *
 * It is pure, so every case is tested in a table. Asking the API whose key a
 * key is happens afterwards, in the command: here it is only `OfKey`, and
 * what its answer comes to is `keyEnvironment`.
 */
import {
  type EnvironmentId,
  local as localEnvironment,
} from "@durablehooks/kernel/EnvironmentId";
import type { Principal } from "@durablehooks/tenancy/domain/Principal";
import { Option, type Redacted, Result, Schema } from "effect";
import type { Stored } from "./Credentials.ts";

/** What a command was told on its command line and in its environment. */
export interface Inputs {
  readonly apiUrl: Option.Option<string>;
  readonly local: boolean;
  readonly apiKey: Option.Option<Redacted.Redacted>;
  readonly environment: Option.Option<EnvironmentId>;
}

export interface Api {
  /** The base URL, without a trailing slash: the key sessions are kept by. */
  readonly url: string;
  /** Whether it is the local stack that `bun run dev` serves. */
  readonly local: boolean;
}

export type Credential =
  | { readonly _tag: "None" }
  | { readonly _tag: "ApiKey"; readonly key: Redacted.Redacted }
  | {
      readonly _tag: "Session";
      readonly token: string;
      readonly email: string;
    };

export type EnvironmentChoice =
  | { readonly _tag: "Named"; readonly id: EnvironmentId }
  /** The key's own: ask the API whose key it is. */
  | { readonly _tag: "OfKey" }
  | { readonly _tag: "Selected"; readonly id: EnvironmentId }
  | { readonly _tag: "Local" }
  | { readonly _tag: "Unselected" };

export interface Target {
  readonly api: Api;
  readonly credential: Credential;
  readonly environment: EnvironmentChoice;
}

/** The command line names a target that cannot be. */
export class TargetUnclear extends Schema.TaggedError<TargetUnclear>()(
  "TargetUnclear",
  { message: Schema.String },
) {}

/** No environment was named, and none is selected for a hosted API. */
export class EnvironmentUnselected extends Schema.TaggedError<EnvironmentUnselected>()(
  "EnvironmentUnselected",
  { message: Schema.String },
) {}

const trimmed = (url: string): string => url.replace(/\/+$/, "");

const loopback: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
]);

/** The same server: one address, or both this machine's on one port. */
const sameServer = (a: string, b: string): boolean => {
  if (trimmed(a) === trimmed(b)) {
    return true;
  }
  if (!URL.canParse(a) || !URL.canParse(b)) {
    return false;
  }
  const [x, y] = [new URL(a), new URL(b)];
  return (
    x.protocol === y.protocol &&
    x.port === y.port &&
    x.pathname.replace(/\/+$/, "") === y.pathname.replace(/\/+$/, "") &&
    loopback.has(x.hostname) &&
    loopback.has(y.hostname)
  );
};

/** Whether an address is the local stack's, by any of this machine's names. */
export const isLocal = (url: string, localUrl: string): boolean =>
  sameServer(url, localUrl);

const api = (url: string, localUrl: string): Api => ({
  url: trimmed(url),
  local: isLocal(url, localUrl),
});

const conflict = new TargetUnclear({
  message:
    "--local and --api-url (or DURABLEHOOKS_API_URL) name different APIs. Give one of them.",
});

/** The API a command names outright, if it names one. */
const named = (
  inputs: Pick<Inputs, "apiUrl" | "local">,
  localUrl: string,
): Result.Result<Option.Option<Api>, TargetUnclear> => {
  if (inputs.local && Option.isSome(inputs.apiUrl)) {
    return Result.fail(conflict);
  }
  if (Option.isSome(inputs.apiUrl)) {
    return Result.succeed(Option.some(api(inputs.apiUrl.value, localUrl)));
  }
  return Result.succeed(
    inputs.local ? Option.some(api(localUrl, localUrl)) : Option.none(),
  );
};

export const resolve = (
  inputs: Inputs,
  stored: Stored,
  localUrl: string,
): Result.Result<Target, TargetUnclear> =>
  Result.map(named(inputs, localUrl), (given) => {
    const chosen = Option.getOrElse(given, () =>
      api(stored.current ?? localUrl, localUrl),
    );
    const session = stored.sessions[chosen.url];

    const credential: Credential = Option.isSome(inputs.apiKey)
      ? { _tag: "ApiKey", key: inputs.apiKey.value }
      : session === undefined
        ? { _tag: "None" }
        : { _tag: "Session", token: session.token, email: session.email };

    const environment: EnvironmentChoice = Option.isSome(inputs.environment)
      ? { _tag: "Named", id: inputs.environment.value }
      : credential._tag === "ApiKey"
        ? { _tag: "OfKey" }
        : credential._tag === "Session" && session?.environment !== undefined
          ? { _tag: "Selected", id: session.environment }
          : chosen.local
            ? { _tag: "Local" }
            : { _tag: "Unselected" };

    return { api: chosen, credential, environment };
  });

/**
 * The API that `dh login`, `dh logout` and `dh use` mean: the one named,
 * else the current one, else the only one with a session. So after
 * `dh use local`, `dh use <environment>` goes back without the address being
 * given again. `None` when nothing says which.
 */
export const remembered = (
  inputs: Pick<Inputs, "apiUrl" | "local">,
  stored: Stored,
  localUrl: string,
): Result.Result<Option.Option<Api>, TargetUnclear> =>
  Result.map(named(inputs, localUrl), (given) => {
    if (Option.isSome(given)) {
      return given;
    }
    if (stored.current !== undefined) {
      return Option.some(api(stored.current, localUrl));
    }
    const [only, ...others] = Object.keys(stored.sessions);
    return only !== undefined && others.length === 0
      ? Option.some(api(only, localUrl))
      : Option.none();
  });

/** What to say when a command has no environment to act on. */
export const unselected = (where: Target): EnvironmentUnselected =>
  new EnvironmentUnselected({
    message:
      where.credential._tag === "Session"
        ? `No environment is selected for ${where.api.url}.\nChoose one with \`dh use\`, or name one with -e.`
        : `You are not signed in to ${where.api.url}.\nSign in with \`dh login\`, or give a key with --api-key.`,
  });

/**
 * The environment an `OfKey` target comes to, once the API has said whose
 * the key is. A key on a stack with sign-in off stands for nobody in
 * particular: the API says `Anyone`, and the local stack acts on its local
 * environment. Anywhere else a key that is no key holder's has none.
 */
export const keyEnvironment = (
  where: Target,
  who: Principal,
): Result.Result<EnvironmentId, EnvironmentUnselected> => {
  if (who._tag === "KeyHolder") {
    return Result.succeed(who.environmentId);
  }
  return where.api.local
    ? Result.succeed(localEnvironment)
    : Result.fail(unselected(where));
};
