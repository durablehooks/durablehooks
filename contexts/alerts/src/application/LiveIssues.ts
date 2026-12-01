/**
 * The port alerts read an issue as it stands now through, when one held is
 * about to be told: its counts then, or `None` once it is resolved. The
 * environment object fills it from the delivery context's issues, which
 * this context does not import.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type Effect, type Option } from "effect";
import type { AlertIssue } from "../domain/Alert.ts";

export class LiveIssues extends Context.Service<
  LiveIssues,
  {
    /** The issue as it stands, if it is still live. */
    readonly find: (
      issueId: string,
    ) => Effect.Effect<Option.Option<AlertIssue>, PersistenceError>;
  }
>()("@durablehooks/alerts/application/LiveIssues") {}
