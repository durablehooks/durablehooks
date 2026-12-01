/**
 * The dashboard's product analytics: which page is shown, and who is
 * looking. The root (`App.ts`) is the one caller, through its Commands.
 *
 * It is a service so that the dashboard does not know whether anything is
 * sent. `none` sends nothing, and is what the tests and every dashboard
 * built without a PostHog token have. The entry module (`main.ts`)
 * provides the real one (`../PostHogLayer.ts`) only in a script built with
 * a token, which is also the only script that carries the SDK.
 *
 * Errors and Command runs are not reported here: the real layer watches
 * Effect UI's message log for them, so no screen has to (see
 * `PostHogLayer.ts`). What any of it may say is in `domain/Analytics.ts`.
 */
import { Context, Effect, Layer } from "effect";
import type { Page } from "../domain/Analytics.ts";

export class Analytics extends Context.Service<
  Analytics,
  {
    /** A page was shown. */
    readonly page: (page: Page) => Effect.Effect<void>;
    /** A person is signed in, known by their user id and nothing else. */
    readonly identify: (personId: string) => Effect.Effect<void>;
    /** Nobody is signed in: what follows is no longer theirs. */
    readonly forget: Effect.Effect<void>;
  }
>()("@durablehooks/web/app/Analytics") {
  /** Sends nothing. */
  static readonly none = Layer.succeed(
    Analytics,
    Analytics.of({
      page: () => Effect.void,
      identify: () => Effect.void,
      forget: Effect.void,
    }),
  );
}
