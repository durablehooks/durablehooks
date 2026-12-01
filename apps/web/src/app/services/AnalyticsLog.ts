/**
 * Effect UI's message log, read for product analytics: what of it is
 * reported, and as what.
 *
 * The message log (`MessageLog` in `@effect/ui`) is the one place the
 * runtime tells about every instance: each Command run and how it ended,
 * and each failure, with its Cause and where it happened. The devtools
 * read it; so does the real analytics layer (`../PostHogLayer.ts`), as
 * one more sink beside them, and turns the few entries below into
 * reports. Nothing in a screen calls analytics for them.
 *
 * - A Command run, by its name, and the tag of the message it ended with
 *   (`SucceededIssueKey`, `FailedIssueKey`), `silent` when it ended with
 *   none, or that it was interrupted or died. Never its arguments, and
 *   never the message's fields. The Commands `Analytics.ts` ignores are
 *   left out.
 * - A defect: an instance that failed (in its view, its `update`, a
 *   Command that died, a Layer), or a query whose fetch died. A typed
 *   failure a screen expects (a 401, a refusal) is a message or a query's
 *   `Failure` and is never one: a Command maps it to a message, and a
 *   query's result is only reported when its Cause holds a defect. Of a
 *   defect, its type, its message and its stack are sent (`errorOf`),
 *   with the component and the step it failed in, and the path without
 *   its keys. Never the Model, props, arguments or a query's result.
 */
import type { MessageLog } from "@effect/ui";
import { Cause } from "effect";
import { AsyncResult } from "effect/reactivity";
import * as Setting from "../../Analytics.ts";
import { scrubPath, scrubText } from "../domain/Analytics.ts";

/** What a log entry is reported as. */
export type Report =
  | {
      readonly _tag: "CommandRan";
      readonly command: string;
      /** `ended`, `interrupted` or `died`. */
      readonly outcome: "ended" | "interrupted" | "died";
      /** The tag of the message it ended with, `silent`, or why it stopped. */
      readonly result: string;
    }
  | {
      readonly _tag: "Defect";
      readonly error: Error;
      readonly where: {
        readonly component: string;
        /** Where it failed: `view`, `update`, `command`, a query's fetch. */
        readonly in: string;
        readonly path: string;
      };
    };

/** A frame of a stack, in V8's form (`at f (...)`) or the others' (`f@...`). */
const frame = /^\s*at\s|@/;

/**
 * An error as it may be sent: a fresh `Error` with the original's type,
 * its message scrubbed (`scrubText`), and its stack's frames alone. A
 * V8 stack starts with the message, which is not sent twice, nor
 * unscrubbed. A defect that is not an `Error` is named by its kind only:
 * its contents may be anything.
 */
export const errorOf = (defect: unknown): Error => {
  if (!(defect instanceof Error)) {
    const error = new Error(
      `A defect that is not an Error (${defect === null ? "null" : typeof defect})`,
    );
    error.name = "Defect";
    return error;
  }
  const tag = (defect as { readonly _tag?: unknown })._tag;
  const error = new Error(scrubText(defect.message));
  error.name =
    typeof tag === "string" && tag !== "" ? tag : defect.name || "Error";
  error.stack = (defect.stack ?? "")
    .split("\n")
    .filter((line) => frame.test(line))
    .map(scrubText)
    .join("\n");
  return error;
};

/** The component an instance's path ends with. */
const componentOf = (path: string): string =>
  path
    .split("/")
    .filter((segment) => segment !== "")
    .at(-1)
    ?.replace(/\[.*$/, "") ?? "";

const where = (path: string, failedIn: string) => ({
  component: componentOf(path),
  in: failedIn,
  path: scrubPath(path),
});

/**
 * Makes a reader of the log. It remembers the Causes it has reported, so
 * a query that died is reported once, not once per screen that shows it.
 */
export const makeReader = (): ((
  entry: MessageLog.Entry,
) => ReadonlyArray<Report>) => {
  const reported = new WeakSet<object>();
  const once = (cause: object): boolean => {
    if (reported.has(cause)) {
      return false;
    }
    reported.add(cause);
    return true;
  };
  return (entry) => {
    switch (entry._tag) {
      case "Update": {
        const source = entry.source;
        if (
          source._tag !== "Command" ||
          Setting.isIgnoredCommand(source.name)
        ) {
          return [];
        }
        const message = entry.message as { readonly _tag?: unknown } | null;
        const tag =
          typeof message === "object" &&
          message !== null &&
          typeof message._tag === "string"
            ? message._tag
            : "message";
        return [
          {
            _tag: "CommandRan",
            command: source.name,
            outcome: "ended",
            result: tag,
          },
        ];
      }
      case "CommandEnded":
        // A run that sent a message was reported with it, above.
        return entry.silent && !Setting.isIgnoredCommand(entry.name)
          ? [
              {
                _tag: "CommandRan",
                command: entry.name,
                outcome: "ended",
                result: "silent",
              },
            ]
          : [];
      case "CommandInterrupted":
        return Setting.isIgnoredCommand(entry.name)
          ? []
          : [
              {
                _tag: "CommandRan",
                command: entry.name,
                outcome: "interrupted",
                result: entry.reason,
              },
            ];
      case "Failed": {
        if (!Cause.hasDies(entry.cause) && !Cause.hasFails(entry.cause)) {
          return [];
        }
        const reports: Array<Report> = [];
        if (
          entry.in === "command" &&
          entry.name !== undefined &&
          !Setting.isIgnoredCommand(entry.name)
        ) {
          reports.push({
            _tag: "CommandRan",
            command: entry.name,
            outcome: "died",
            result: "defect",
          });
        }
        if (once(entry.cause)) {
          reports.push({
            _tag: "Defect",
            error: errorOf(Cause.squash(entry.cause)),
            where: where(entry.path, entry.in),
          });
        }
        return reports;
      }
      case "QueryChanged": {
        const result = entry.result;
        if (
          !AsyncResult.isAsyncResult(result) ||
          !AsyncResult.isFailure(result) ||
          !Cause.hasDies(result.cause) ||
          !once(result.cause)
        ) {
          return [];
        }
        return [
          {
            _tag: "Defect",
            error: errorOf(Cause.squash(result.cause)),
            where: where(entry.path, `query ${entry.name}`),
          },
        ];
      }
      default:
        return [];
    }
  };
};
