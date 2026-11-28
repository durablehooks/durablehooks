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
 * - **Ingest**: `--ingest-url` (or `DURABLEHOOKS_INGEST_URL`), else the local
 *   stack's when the API is the local one, else not known.
 *
 * It is pure, so every case is tested in a table. Asking the API whose key a
 * key is happens afterwards, in the command: here it is only `OfKey`.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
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

const trimmed = (url: string): string => url.replace(/\/+$/, "");

const api = (url: string, localUrl: string): Api => ({
  url: trimmed(url),
  local: trimmed(url) === trimmed(localUrl),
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

/**
 * Where the ingest Worker that goes with an API is served, for a command
 * that posts a webhook or prints the address to post to. `--ingest-url` (or
 * `DURABLEHOOKS_INGEST_URL`) when given, else the local stack's when the API
 * is the local one. The API does not say where its ingest is, so a hosted
 * API without the flag has none: `None`.
 */
export const ingest = (
  given: Option.Option<string>,
  where: Api,
  localIngestUrl: string,
): Option.Option<string> =>
  Option.isSome(given)
    ? Option.some(trimmed(given.value))
    : where.local
      ? Option.some(trimmed(localIngestUrl))
      : Option.none();
