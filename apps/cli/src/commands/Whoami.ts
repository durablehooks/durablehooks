/**
 * `dh whoami`: who the API takes the caller for, and which API and
 * environment plain commands go to.
 *
 * With `--json` the API's answer is printed exactly as it encodes it,
 * under `principal`, beside where it was asked (`apiUrl`) and the
 * environment commands act on (`environmentId`, `null` when none is
 * selected), which are `dh`'s and not the API's.
 */
import { SessionGroup } from "@durablehooks/api/Api";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Effect, Option, Schema } from "effect";
import { Command } from "effect/cli";
import {
  answerOf,
  client,
  describe,
  environmentOf,
  sessionEnded,
  show,
  target,
} from "../Dh.ts";
import * as TenancyFormat from "../TenancyFormat.ts";

const WhoAmI = Schema.Struct({
  apiUrl: Schema.String,
  environmentId: Schema.NullOr(EnvironmentId),
  principal: answerOf(SessionGroup.endpoints.whoami),
});

export const whoami = Command.make(
  "whoami",
  {},
  Effect.fn(function* () {
    const where = yield* target;
    const api = yield* client;
    const who = yield* api.session.whoami();
    const environmentId = yield* environmentOf(where).pipe(
      Effect.map(Option.some),
      Effect.catchTag("EnvironmentUnselected", () =>
        Effect.succeed(Option.none()),
      ),
    );
    yield* show(
      WhoAmI,
      {
        apiUrl: where.api.url,
        environmentId: Option.getOrNull(environmentId),
        principal: who,
      },
      () =>
        Effect.gen(function* () {
          return [
            who._tag === "SignedInUser" && where.credential._tag === "Session"
              ? `Signed in as ${where.credential.email} (user ${who.userId}).`
              : TenancyFormat.principal(who),
            "",
            `  API          ${where.api.url}${where.api.local ? " (the local stack)" : ""}`,
            `  environment  ${
              Option.isSome(environmentId)
                ? yield* describe(environmentId.value)
                : "none selected: choose one with `dh use`"
            }`,
          ].join("\n");
        }),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Say who the API takes you for, and which API and environment commands go to",
  ),
);
