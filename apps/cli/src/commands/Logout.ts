/**
 * `dh logout`: ends the session on the API and forgets it here. If that
 * API was current, plain commands go back to the local stack. A session the
 * API could not be told about is still forgotten, and it says so.
 */
import { Console, Effect, Option, Redacted, Schema } from "effect";
import { Command } from "effect/cli";
import * as Credentials from "../Credentials.ts";
import * as DeviceSignIn from "../DeviceSignIn.ts";
import { dh, localStack, printJson, rememberedApi } from "../Dh.ts";

/**
 * What `dh logout --json` prints: the API signed out of, if there was a
 * session for one, and whether the API itself ended it.
 */
const LogoutResult = Schema.Struct({
  apiUrl: Schema.NullOr(Schema.String),
  signedOut: Schema.Boolean,
  endedOnApi: Schema.Boolean,
});

export const logout = Command.make(
  "logout",
  {},
  Effect.fn(function* () {
    const root = yield* dh;
    const local = yield* localStack;
    // Prose is the result for a person; with --json it goes to stderr.
    const say = (lines: ReadonlyArray<string>) =>
      (root.json ? Console.error : Console.log)(lines.join("\n"));
    const result = (value: typeof LogoutResult.Type) =>
      root.json ? printJson(LogoutResult, value) : Effect.void;

    const known = yield* rememberedApi;
    if (Option.isNone(known)) {
      yield* say(["There is no session to sign out of."]);
      return yield* result({
        apiUrl: null,
        signedOut: false,
        endedOnApi: false,
      });
    }
    const where = known.value;
    const before = yield* Credentials.load;
    const session = before.sessions[where.url];
    if (session === undefined) {
      yield* say([`There was no session for ${where.url}.`]);
      return yield* result({
        apiUrl: where.url,
        signedOut: false,
        endedOnApi: false,
      });
    }

    const ended = yield* DeviceSignIn.signOut(
      where.url,
      Redacted.make(session.token),
    );
    yield* Credentials.modify(Credentials.withoutSession(where.url));

    const lines = [`Signed out of ${where.url}.`];
    if (!ended) {
      lines.push(
        "The API could not be told, so the session stays valid there until it expires. It is forgotten here.",
      );
    }
    if (before.current === where.url && !where.local) {
      lines.push(`Commands now go to the local stack, at ${local.apiUrl}.`);
    }
    yield* say(lines);
    yield* result({ apiUrl: where.url, signedOut: true, endedOnApi: ended });
  }),
).pipe(
  Command.withDescription(
    "End the session on the API and forget it here; commands go back to the local stack",
  ),
);
