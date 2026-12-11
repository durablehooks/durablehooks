/**
 * An owner of a hosted account, for the hosted journeys that are not about
 * signing in: a new allowlisted address, an account made through the
 * sign-in system's own endpoints (signed up, then confirmed with the code
 * mailed to the address, which gives the session), and what a first login
 * leaves (the
 * workspace Personal with its environment production), made through the
 * API.
 *
 * It is quick, with no device flow: `dh login` waits at least one 2-second
 * poll, and it has journeys of its own (`sign-in-page`, and `context` for
 * signing in again). So a worker signs an owner up once per call of `once()`,
 * and each journey works in an environment of its own (`environment`), with
 * a `dh` of its own (`cli`): a config directory holding the owner's session
 * as `dh login` would have stored it, in the file docs/definition.md names,
 * `credentials.json`. Journeys that change what `dh` remembers (`dh use`,
 * `dh logout`) therefore never disturb each other.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect, Schedule, Schema, type Scope, Semaphore } from "effect";
import * as Browser from "./Browser.ts";
import * as Dh from "./Dh.ts";
import * as Http from "./Http.ts";
import type { WorldServices } from "./Journey.ts";
import { HostedStack, OpenStack } from "./LocalStack.ts";
import * as Names from "./Names.ts";
import { Accounts } from "./World.ts";

export const password = "correct horse battery staple";

/** An environment as the API and `dh environments ... --json` give it. */
export const Environment = Schema.Struct({
  id: Schema.String,
  workspaceId: Schema.String,
  name: Schema.String,
  slug: Schema.String,
});
export type Environment = typeof Environment.Type;

export const Workspace = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
});

/** The file `dh` keeps its sessions in (docs/definition.md, `credentials.json`). */
const Credentials = Schema.fromJsonString(
  Schema.Struct({
    current: Schema.optionalKey(Schema.String),
    sessions: Schema.Record(
      Schema.String,
      Schema.Struct({
        token: Schema.String,
        email: Schema.String,
        environment: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
);

const Token = Schema.Struct({ token: Schema.String });

export interface Owner {
  readonly email: string;
  /** A session of the owner's, as a bearer token. */
  readonly token: string;
  readonly workspace: typeof Workspace.Type;
  readonly production: Environment;
  /** A plain request to the hosted API as this owner. */
  readonly api: (
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    json?: unknown,
  ) => Effect.Effect<Http.Response>;
  /** A new environment in the owner's workspace, for one journey. */
  readonly environment: (purpose: string) => Effect.Effect<Environment>;
  /** Where a sender posts to for an environment, before the source. */
  readonly ingest: (environment: Environment) => string;
  /**
   * A `dh` of its own, signed in as this owner, its plain commands acting on
   * `environment` (production unless given). `token` signs it in with
   * another session of the same account; `env` is what a person might
   * export beside it.
   */
  readonly cli: (options?: {
    readonly environment?: Environment;
    readonly token?: string;
    readonly env?: Readonly<Record<string, string>>;
  }) => Effect.Effect<Dh.Dh, never, WorldServices | Scope.Scope>;
  /** Another session of the same account, signed in with the password. */
  readonly newSession: Effect.Effect<string>;
}

/** The session a `dh` stored for an API, as its config directory holds it. */
export const storedToken = (dh: Dh.Dh, apiUrl: string) =>
  Effect.gen(function* () {
    const text = yield* Effect.try(() =>
      readFileSync(join(dh.configDir, "credentials.json"), "utf8"),
    );
    const stored = yield* Schema.decodeUnknownEffect(Credentials)(text);
    const session = stored.sessions[apiUrl];
    return session === undefined ? yield* Effect.fail("no session") : session;
  }).pipe(Effect.option);

/** A JSON answer decoded, or a defect saying what came instead. */
const decode = <S extends Schema.Top>(
  schema: S,
  status: number,
  body: unknown,
) =>
  Schema.decodeUnknownEffect(schema)(body).pipe(
    Effect.mapError(
      () => new Error(`unexpected answer ${status}: ${JSON.stringify(body)}`),
    ),
    Effect.orDie,
  ) as Effect.Effect<S["Type"]>;

/** Signs a new owner up, from nothing. */
export const signUp: Effect.Effect<Owner, never, WorldServices> = Effect.gen(
  function* () {
    const hosted = yield* HostedStack;
    const email = yield* (yield* Accounts).next;
    const browser = yield* Browser.make(hosted.apiUrl);
    const confirmed = yield* Browser.signUpConfirmed(browser, {
      name: "Owner",
      email,
      password,
    });
    const { token } = yield* decode(Token, confirmed.status, confirmed.body);
    const api = (
      method: "GET" | "POST" | "PUT" | "DELETE",
      path: string,
      json?: unknown,
    ) =>
      Http.send(method, `${hosted.apiUrl}${path}`, {
        token,
        ...(json === undefined ? {} : { json }),
      });
    const created = <S extends Schema.Top>(
      schema: S,
      path: string,
      json: unknown,
    ) =>
      api("POST", path, json).pipe(
        // Setting up is not what a journey tests: a control database busy
        // for a moment (e2e/README.md, "What this suite found") is asked again.
        Effect.repeat({
          while: (response) => response.status >= 500,
          times: 5,
          schedule: Schedule.spaced("100 millis"),
        }),
        Effect.flatMap((response) =>
          decode(schema, response.status, Http.json(response)),
        ),
      );
    const workspace = yield* created(Workspace, "/v1/workspaces", {
      name: "Personal",
    });
    const create = (name: string) =>
      created(Environment, `/v1/workspaces/${workspace.id}/environments`, {
        name,
      });
    const production = yield* create("production");

    const cli: Owner["cli"] = (options = {}) =>
      Effect.gen(function* () {
        const dh = yield* Dh.make({
          local: yield* OpenStack,
          hosted,
          ...(options.env === undefined ? {} : { env: options.env }),
        });
        const stored = yield* Schema.encodeEffect(Credentials)({
          current: hosted.apiUrl,
          sessions: {
            [hosted.apiUrl]: {
              token: options.token ?? token,
              email,
              environment: (options.environment ?? production).id,
            },
          },
        }).pipe(Effect.orDie);
        yield* Effect.sync(() =>
          writeFileSync(join(dh.configDir, "credentials.json"), stored, {
            mode: 0o600,
          }),
        );
        return dh;
      });

    const owner: Owner = {
      email,
      token,
      workspace,
      production,
      api,
      environment: (purpose) =>
        Effect.flatMap(Names.word(6), (word) => create(`${purpose}-${word}`)),
      ingest: (environment) => `${hosted.ingestUrl}/in/${environment.slug}`,
      cli,
      newSession: Effect.flatMap(
        browser.signIn({ email, password }),
        (answer) =>
          Effect.map(
            decode(Token, answer.status, answer.body),
            (signedIn) => signedIn.token,
          ),
      ),
    };
    return owner;
  },
);

/**
 * One owner for every journey in this worker that asks through the same
 * call, signed up by the first. Call it once at the top of a file; twice
 * for two owners.
 */
export const once = (): Effect.Effect<Owner, never, WorldServices> => {
  let owner: Owner | undefined;
  const lock = Semaphore.makeUnsafe(1);
  return lock.withPermit(
    Effect.suspend(() =>
      owner !== undefined
        ? Effect.succeed(owner)
        : Effect.tap(signUp, (signedUp) =>
            Effect.sync(() => {
              owner = signedUp;
            }),
          ),
    ),
  );
};
