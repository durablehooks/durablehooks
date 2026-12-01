/**
 * Who is told, once it is stored, that an issue opened, was acknowledged
 * or was resolved: the events exactly as the change log has them. Told
 * after the transaction, never in it, and it cannot fail or hold up what
 * it is told of: an attempt is recorded and a person's change is answered
 * whatever the listener does.
 *
 * The environment object fills it with nothing today (`none`); alerts,
 * which tell a person an issue opened and was resolved, hang off it.
 */
import { Context, Effect, Layer } from "effect";
import type { IssueEvent } from "../domain/IssueEvent.ts";

export class IssueListener extends Context.Service<
  IssueListener,
  {
    readonly heard: (events: ReadonlyArray<IssueEvent>) => Effect.Effect<void>;
  }
>()("@durablehooks/delivery/application/IssueListener") {
  /** A listener that does nothing. */
  static readonly none = Layer.succeed(
    IssueListener,
    IssueListener.of({ heard: () => Effect.void }),
  );
}
