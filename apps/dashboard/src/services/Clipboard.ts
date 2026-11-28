/**
 * The system clipboard, behind a service so a test can see what was copied
 * without a browser.
 */
import { Context, Effect, Layer } from "effect";

export class Clipboard extends Context.Service<
  Clipboard,
  {
    /** Puts text on the clipboard. `false` when the browser would not. */
    readonly write: (text: string) => Effect.Effect<boolean>;
  }
>()("@durablehooks/dashboard/Clipboard") {
  static readonly layer = Layer.succeed(
    Clipboard,
    Clipboard.of({
      write: (text) =>
        Effect.tryPromise(() =>
          globalThis.navigator.clipboard.writeText(text),
        ).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ),
    }),
  );
}
