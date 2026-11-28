/**
 * `dh use`: chooses the environment plain commands act on, by identifier,
 * slug or name (`Selection.ts`), and makes its API current; `dh use local`
 * goes to the local stack, keeping every session, so `dh use <environment>`
 * goes back without signing in again.
 *
 * Its calls carry the session of the API it means, which after
 * `dh use local` is not the current one: a 401 is "your session has ended"
 * for that session (`sessionEndedFor`).
 */
import {
  EnvironmentId,
  local as localEnvironment,
} from "@durablehooks/kernel/EnvironmentId";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { Effect, flow, Option, Redacted, Schema } from "effect";
import { Argument, Command } from "effect/cli";
import * as Choose from "../Choose.ts";
import * as Credentials from "../Credentials.ts";
import {
  clientFor,
  localStack,
  noApi,
  rememberedApi,
  sessionEndedFor,
  show,
} from "../Dh.ts";
import * as Ingest from "../Ingest.ts";
import * as Selection from "../Selection.ts";
import * as TenancyFormat from "../TenancyFormat.ts";

/** What `dh use --json` prints: the API and environment commands now go to. */
const SelectResult = Schema.Struct({
  apiUrl: Schema.String,
  environmentId: Schema.NullOr(EnvironmentId),
  environment: Schema.NullOr(Environment),
});

/** `dh use local`: the local stack, with every session kept. */
const useLocal = Effect.gen(function* () {
  const local = yield* localStack;
  const stored = yield* Credentials.modify(Credentials.withCurrent(undefined));
  const kept = Object.keys(stored.sessions).filter(
    (url) => url !== local.apiUrl,
  );
  yield* show(
    SelectResult,
    {
      apiUrl: local.apiUrl,
      environmentId: localEnvironment,
      environment: null,
    },
    () =>
      [
        `Commands now go to the local stack, at ${local.apiUrl}.`,
        ...(kept.length > 0
          ? [
              `Your session for ${kept.join(", ")} is kept: \`dh use <environment>\` goes back to it.`,
            ]
          : []),
      ].join("\n"),
  );
});

export const use = Command.make(
  "use",
  {
    choice: Argument.String("environment").pipe(
      Argument.withDescription(
        "An environment's identifier, slug or name, or `local` for the local stack. Asked for when absent",
      ),
      Argument.optional,
    ),
  },
  Effect.fn(function* ({ choice }) {
    if (Option.isSome(choice) && choice.value === "local") {
      return yield* useLocal;
    }

    const known = yield* rememberedApi;
    if (Option.isNone(known)) {
      return yield* noApi;
    }
    const where = known.value;
    const session = (yield* Credentials.load).sessions[where.url];
    if (session === undefined) {
      return yield* new Selection.SelectionUnclear({
        message: where.local
          ? `There is no session for ${where.url}. The local stack acts on its local environment without one.`
          : `There is no session for ${where.url}. Sign in with \`dh login\` first.`,
      });
    }
    const asSession = sessionEndedFor(where.url, {
      _tag: "Session",
      token: session.token,
      email: session.email,
    });

    const api = yield* clientFor(
      where.url,
      Option.some(Redacted.make(session.token)),
    );
    const all = yield* Choose.everyEnvironment(
      api,
      yield* api.workspaces.list().pipe(asSession),
    ).pipe(asSession);
    if (all.length === 0) {
      return yield* Selection.noEnvironments;
    }

    const picked: Selection.Placed = Option.isSome(choice)
      ? yield* Effect.fromResult(Selection.pick(all, choice.value))
      : yield* Option.match(Selection.only(all), {
          onSome: Effect.succeed,
          onNone: () =>
            Effect.flatMap(Choose.ask(all), (asked) =>
              Option.match(asked, {
                onSome: Effect.succeed,
                onNone: () => Effect.fail(Selection.unnamed(all)),
              }),
            ),
        });

    yield* Credentials.modify(
      flow(
        Credentials.withEnvironment(where.url, picked.environment.id),
        Credentials.withCurrent(where.url),
      ),
    );
    yield* show(
      SelectResult,
      {
        apiUrl: where.url,
        environmentId: picked.environment.id,
        environment: picked.environment,
      },
      () =>
        Effect.map(Ingest.baseOf(api, picked.environment.slug), (ingest) =>
          [
            `Commands now act on ${picked.environment.name}, at ${where.url}.`,
            "",
            TenancyFormat.inUse({ ...picked, ingest }),
          ].join("\n"),
        ),
    );
  }),
).pipe(
  Command.withDescription(
    "Choose the environment plain commands act on, or `local` for the local stack",
  ),
);
