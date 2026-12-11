/**
 * The object's WebSockets, as the relay (`RelaySockets.ts`) and the
 * watchers (`WatcherSockets.ts`) use them: accepted with the hibernation
 * API, so each carries its tags and its attachment across the object's
 * eviction, and listed by tag from the runtime, never kept in memory.
 *
 * A port, so the object's code runs on workerd's sockets when deployed
 * (`EnvironmentLive.ts` fills it from `Cloudflare.DurableObjectState`, each
 * socket from a `Cloudflare.WebSocket`) and on stand-ins in a test.
 *
 * A socket is not compared by identity: the runtime may hand the same
 * socket to a handler and to `list` as two objects. Who a socket is lives
 * in its attachment.
 */
import { Context, type Effect, type Schema } from "effect";
import type { HttpServerResponse } from "effect/http";

/** One accepted socket. */
export interface Socket {
  /** Sends a text frame. */
  readonly send: (data: string) => Effect.Effect<void>;
  /** Closes it; one already closed is passed over, never a failure. */
  readonly close: (code: number, reason: string) => Effect.Effect<void>;
  /** Whether it is open now, as the runtime says. */
  readonly isOpen: () => boolean;
  /** The tags it was accepted with. */
  readonly tags: Effect.Effect<ReadonlyArray<string>>;
  /**
   * When the runtime last answered its `ping` (`autoRespond`), or `null`
   * if it never has.
   */
  readonly lastPing: Effect.Effect<Date | null>;
  /** Encodes a value and keeps it with the socket. */
  readonly setAttachment: <S extends Schema.Constraint>(
    schema: S,
    value: NoInfer<S["Type"]>,
  ) => Effect.Effect<void, unknown, S["EncodingServices"]>;
  /** Reads back what was kept; fails if nothing was, or it does not decode. */
  readonly getAttachment: <S extends Schema.Constraint>(
    schema: S,
  ) => Effect.Effect<S["Type"], unknown, S["DecodingServices"]>;
}

export class ObjectSockets extends Context.Service<
  ObjectSockets,
  {
    /** Every socket the runtime holds, or those with `tag`. */
    readonly list: (tag?: string) => Effect.Effect<ReadonlyArray<Socket>>;
    /**
     * Accepts the upgrade being answered, with `tags`: the 101 to return,
     * and the socket.
     */
    readonly upgrade: (options?: {
      readonly tags?: ReadonlyArray<string>;
    }) => Effect.Effect<
      readonly [HttpServerResponse.HttpServerResponse, Socket]
    >;
    /**
     * Has the runtime answer the text `request` with `response` on every
     * socket, without waking the object.
     */
    readonly autoRespond: (
      request: string,
      response: string,
    ) => Effect.Effect<void>;
  }
>()("@durablehooks/environment/ObjectSockets") {}
