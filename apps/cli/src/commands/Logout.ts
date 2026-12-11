/**
 * `dh logout`: ends the session on the API and forgets it here. If that
 * API was current, plain commands go back to the hosted API. A session the
 * API could not be told about is still forgotten, and it says so.
 */
import { Console, Effect, Redacted, Schema } from "effect";
import { Command } from "effect/cli";
import * as Credentials from "../Credentials.ts";
import * as DeviceSignIn from "../DeviceSignIn.ts";
import { dh, places, printJson, rememberedApi } from "../Dh.ts";

/**
 * What `dh logout --json` prints: the API it meant, whether there was a
 * session for it, and whether the API itself ended it. `apiUrl` stays
 * nullable for scripts written when it could be `null`.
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
    const { hostedUrl } = yield* places;
    // Prose is the result for a person; with --json it goes to stderr.
    const say = (lines: ReadonlyArray<string>) =>
      (root.json ? Console.error : Console.log)(lines.join("\n"));
    const result = (value: typeof LogoutResult.Type) =>
      root.json ? printJson(LogoutResult, value) : Effect.void;

    const where = yield* rememberedApi;
    const before = yield* Credentials.load;
    const session = before.sessions[where.url];
    if (session === undefined) {
      yield* say([`Not logged in to ${where.url}.`]);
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

    const lines = [`Logged out of ${where.url}`];
    if (!ended) {
      lines.push(
        "Warning: the API could not be reached; the session stays valid there until it expires.",
      );
    }
    if (before.current === where.url && where.url !== hostedUrl) {
      lines.push(`Using ${hostedUrl}`);
    }
    yield* say(lines);
    yield* result({ apiUrl: where.url, signedOut: true, endedOnApi: ended });
  }),
).pipe(Command.withDescription("Log out"));
