/**
 * The notifier's `tail()` handler: every other Worker of the stack names
 * the notifier as its Tail Worker (`adapters/notices-queue`'s `ErrorTail`,
 * wired in `alchemy.run.ts`), so Cloudflare calls this after each of their
 * invocations with its trace (docs/notices.md, "Errors").
 *
 * It reads from each `TraceItem` only what the notices context's rules
 * look at (`Invocation`: how it ended, what started it, its exceptions and
 * its log lines), never a header, and asks them whether it was an error
 * (`ErrorTrace.errorOf`). Nearly every invocation was not, and then this
 * returns with no I/O at all. Otherwise it groups what it found
 * (`ErrorGroups.groupsOf`) and puts one `ErrorsSeen` notice on the notices
 * queue, which this Worker's own consumer takes off and counts against
 * each signature's cool-down.
 *
 * It never makes anything worse: it never fails, a trace it cannot read is
 * passed over, and a queue send that fails is logged as a warning and
 * dropped (`QueuedNotices`). The notifier is never its own Tail Worker, so
 * nothing it logs here comes back to it.
 *
 * Alchemy dispatches every handler a Worker exports, `tail` among them, to
 * the listeners the Worker registered (`listen`), as its cron triggers are
 * dispatched to `Cloudflare.Workers.cron`'s.
 */
import type * as cf from "@cloudflare/workers-types";
import type { Notices } from "@durablehooks/notices/application/Notices";
import { groupsOf } from "@durablehooks/notices/domain/ErrorGroups";
import {
  type ErrorSample,
  errorOf,
  type Invocation,
  type TraceLine,
  type Trigger,
} from "@durablehooks/notices/domain/ErrorTrace";
import { ErrorsSeen } from "@durablehooks/notices/domain/Notice";
import type { FunctionContext } from "alchemy/Runtime/Function";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { isWorkerEvent } from "alchemy/Workers/Workerd/WorkerEvent";
import { Clock, DateTime, Effect } from "effect";

/** What started an invocation, from the trace's event. */
const triggerOf = (event: cf.TraceItem["event"]): Trigger => {
  if (event === null || typeof event !== "object") {
    return { _tag: "Other" };
  }
  if ("request" in event) {
    return {
      _tag: "Fetch",
      method: String(event.request.method),
      url: String(event.request.url),
      status:
        event.response === undefined ? null : Number(event.response.status),
    };
  }
  if ("rpcMethod" in event) {
    return { _tag: "Rpc", method: String(event.rpcMethod) };
  }
  if ("cron" in event) {
    return { _tag: "Scheduled", cron: String(event.cron) };
  }
  if ("queue" in event) {
    return { _tag: "Queue", queue: String(event.queue) };
  }
  if ("getWebSocketEvent" in event) {
    return {
      _tag: "WebSocket",
      event: String(event.getWebSocketEvent.webSocketEventType),
    };
  }
  if ("scheduledTime" in event) {
    return { _tag: "Alarm" };
  }
  return { _tag: "Other" };
};

/**
 * An invocation as the rules read it, from Cloudflare's trace item: its
 * fields copied one by one, so nothing else of it is kept.
 */
export const invocationOf = (item: cf.TraceItem): Invocation => ({
  scriptName: item.scriptName ?? null,
  outcome: String(item.outcome),
  trigger: triggerOf(item.event),
  exceptions: (item.exceptions ?? []).map((exception) => ({
    name: String(exception.name),
    message: String(exception.message),
  })),
  logs: (item.logs ?? []).map((log): TraceLine => ({
    level: String(log.level),
    message: log.message,
  })),
});

/**
 * The errors in a tail invocation's trace items, cleaned: none for nearly
 * all. An item that cannot be read is passed over.
 */
export const errorsIn = (
  items: ReadonlyArray<cf.TraceItem>,
  workerOf: (scriptName: string | null) => string,
): ReadonlyArray<ErrorSample> => {
  const found: Array<ErrorSample> = [];
  for (const item of items) {
    try {
      const error = errorOf(invocationOf(item), workerOf);
      if (error !== null) found.push(error);
    } catch {
      // A trace this cannot read says nothing it can tell.
    }
  }
  return found;
};

/**
 * Handles one tail invocation: the notice to send for it, sent, or nothing
 * when it found no error. Never fails.
 */
export const handle = (options: {
  readonly notices: Notices["Service"];
  readonly workerOf: (scriptName: string | null) => string;
}) =>
  Effect.fn("Notifier.tail")(
    function* (items: ReadonlyArray<cf.TraceItem>) {
      const errors = errorsIn(items, options.workerOf);
      if (errors.length === 0) {
        return;
      }
      const at = DateTime.makeUnsafe(yield* Clock.currentTimeMillis);
      yield* options.notices.send(
        new ErrorsSeen({ groups: groupsOf(errors), at }),
      );
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("a tail invocation could not be handled", cause),
    ),
  );

/**
 * Registers `handle` for the Worker's `tail` events. For the Worker's
 * outer Effect, where its other listeners are registered.
 *
 * The Worker's runtime context is always there in its outer Effect, which
 * is where Alchemy's own event sources (`Cloudflare.Workers.cron`) find
 * it too; like theirs, its requirement is left out of the type, which a
 * Worker's outer Effect may not name.
 */
export const listen = (
  handler: (items: ReadonlyArray<cf.TraceItem>) => Effect.Effect<void>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const context = (yield* RuntimeContext) as unknown as FunctionContext;
    yield* context.listen<void, never>((event) =>
      isWorkerEvent(event) && event.type === "tail"
        ? handler(event.input)
        : undefined,
    );
  }) as Effect.Effect<void>;
