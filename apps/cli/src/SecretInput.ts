/**
 * How `dh` reads a secret a person gives it: from an environment variable,
 * from standard input, or asked for without echo when someone is at the
 * keyboard. Never from an argument, which would leave it in the shell's
 * history. `dh verify` and `dh secrets` both read one here; each says in
 * its own words what to do when none was given.
 *
 * It is `Redacted` from the moment it is read.
 */
import { Config, Effect, Redacted, Stdio, Stream } from "effect";
import { Prompt } from "effect/cli";

/** Where a secret is read from. */
export type From =
  | { readonly _tag: "Variable"; readonly name: string }
  | { readonly _tag: "Stdin" }
  | { readonly _tag: "Prompt"; readonly message: string };

/**
 * Standard input as a secret: the line ending a file or `echo` leaves is
 * not part of it.
 */
export const fromStdin = (text: string): string => text.replace(/\r?\n$/, "");

/** Whether a person is at the keyboard to be asked. */
const interactive = Effect.sync(
  () => process.stdin.isTTY === true && process.stdout.isTTY === true,
);

/**
 * The secret, from where `from` says. `unset` is what a variable that is
 * not set fails with, and `none` what nothing given fails with: no
 * keyboard to ask at, a prompt left, or nothing on standard input.
 */
export const read = Effect.fnUntraced(function* <E>(
  from: From,
  failures: { readonly unset: (name: string) => E; readonly none: E },
) {
  switch (from._tag) {
    case "Variable":
      return yield* Config.Redacted(from.name).pipe(
        Effect.mapError(() => failures.unset(from.name)),
      );
    case "Stdin": {
      const text = fromStdin(
        yield* (yield* Stdio.Stdio).stdin.pipe(
          Stream.decodeText,
          Stream.mkString,
          Effect.orDie,
        ),
      );
      return text === ""
        ? yield* Effect.fail(failures.none)
        : Redacted.make(text);
    }
    case "Prompt":
      if (!(yield* interactive)) {
        return yield* Effect.fail(failures.none);
      }
      return yield* Prompt.Hidden({ message: from.message }).pipe(
        Effect.mapError(() => failures.none),
      );
  }
});
