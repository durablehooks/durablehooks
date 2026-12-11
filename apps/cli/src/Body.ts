/**
 * The bytes `-d` names, read: the text itself, a file (`@file`) or
 * standard input (`-`). `dh send` and `dh verify` both take `-d` and mean
 * the same by it, so both read it here; what `-d` says is decided in
 * `Send.bodySource`.
 */
import { Effect, FileSystem, Stdio, Stream } from "effect";
import { type BodySource, SendUsage } from "./Send.ts";

/** The body `source` names; `sample` when there is no `-d`. */
export const read = Effect.fnUntraced(function* (
  source: BodySource,
  sample: Effect.Effect<string>,
) {
  switch (source._tag) {
    case "Sample":
      return new TextEncoder().encode(yield* sample);
    case "Text":
      return new TextEncoder().encode(source.text);
    case "Stdin":
      return yield* Stream.mkUint8Array((yield* Stdio.Stdio).stdin).pipe(
        Effect.orDie,
      );
    case "File": {
      const fs = yield* FileSystem.FileSystem;
      return yield* fs.readFile(source.path).pipe(
        Effect.mapError(
          () =>
            new SendUsage({
              message: `-d @${source.path}: there is no file there that can be read.`,
            }),
        ),
      );
    }
  }
});
