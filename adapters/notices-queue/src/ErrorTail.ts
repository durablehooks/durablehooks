/**
 * The Worker every other Worker sends its traces to: the notifier, as the
 * Tail Worker of each (docs/notices.md, "Errors"). Cloudflare hands it
 * each invocation's trace once the invocation is over, and it tells
 * whoever runs the service about the errors in them.
 *
 * Which Workers a Worker's traces go to is a setting of the Worker itself
 * (`tailConsumers`), so each Worker's props ask for it (`props`). Apps do
 * not import each other, so none of them names the notifier: the stack
 * makes it and gives it to the others through this service
 * (`alchemy.run.ts`). It lives beside the notices queue because the same
 * Workers bind both and an app is where neither can go.
 *
 * The notifier is never its own Tail Worker: a Worker that tails itself
 * would be invoked by its own invocations, for ever. It never asks for
 * `props`, and the stack gives it nothing.
 *
 * A Worker's props are read again in the deployed Worker, where the stack
 * is not, so a Worker asks for this service if it is there, and has no
 * Tail Worker when it is not.
 */
import type * as Cloudflare from "@alchemy.run/cloudflare";
import { Context, Effect, Layer, Option } from "effect";

export class ErrorTail extends Context.Service<
  ErrorTail,
  {
    /**
     * The Worker the others' traces go to: the notifier. Its bindings are
     * nothing a Worker that names it needs.
     */
    // Alchemy's own spelling for "no bindings of its own".
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type
    readonly consumer: Cloudflare.Worker<{}>;
  }
>()("@durablehooks/notices-queue/ErrorTail") {
  /** The stack's: the notifier, made as `worker` makes it. */
  static readonly layer = <E, R>(
    worker: Effect.Effect<Cloudflare.Worker, E, R>,
  ) =>
    Layer.effect(
      ErrorTail,
      Effect.map(worker, (consumer) => ErrorTail.of({ consumer })),
    );
}

/**
 * The part of a Worker's props that sends its traces to the notifier,
 * where the stack gave one: spread it into the props.
 */
export const props = Effect.map(
  Effect.serviceOption(ErrorTail),
  Option.match({
    onNone: () => ({}),
    onSome: ({ consumer }) => ({ tailConsumers: [consumer] }),
  }),
);
