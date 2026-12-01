/**
 * The use cases a person has of issues: reading them, and acknowledging or
 * resolving one by hand.
 *
 * Issues are opened, counted and resolved on their own as attempts are
 * recorded (`IssueStep.ts`, through `settle`), and nothing here does
 * that. Acknowledging says a person has seen an issue: it stays grouped
 * and counted, and is still resolved on its own by the next attempt to its
 * destination that succeeds. Resolving by hand closes it for good: the
 * next failure of its kind opens a new issue. Either, asked of an issue
 * that is past it (acknowledging one acknowledged or resolved, resolving
 * one resolved), answers it as it is and records nothing, so a person
 * who acts as it resolves on its own is not told they failed.
 *
 * `by` is who asked, as a label (as the API labels whoever sets a secret):
 * kept on the issue and on its event.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option } from "effect";
import type { Issue } from "../domain/Issue.ts";
import { IssueAcknowledged, IssueResolved } from "../domain/IssueEvent.ts";
import type { IssueId } from "../domain/IssueId.ts";
import { countCap } from "./DeliveryCount.ts";
import { IssueListener } from "./IssueListener.ts";
import { IssueNotFound } from "./IssueNotFound.ts";
import type { IssuePage, ListIssuesQuery } from "./IssuePage.ts";
import { IssueRepository } from "./IssueRepository.ts";

export class Issues extends Context.Service<
  Issues,
  {
    /** A page of issues, the newest opened first, and how many are live. */
    readonly list: (
      query: ListIssuesQuery,
    ) => Effect.Effect<IssuePage, PersistenceError>;

    readonly get: (
      id: IssueId,
    ) => Effect.Effect<Issue, IssueNotFound | PersistenceError>;

    /** Acknowledges an open issue, and answers it as it now is. */
    readonly acknowledge: (
      id: IssueId,
      by: string,
    ) => Effect.Effect<Issue, IssueNotFound | PersistenceError>;

    /** Resolves a live issue by hand, and answers it as it now is. */
    readonly resolve: (
      id: IssueId,
      by: string,
    ) => Effect.Effect<Issue, IssueNotFound | PersistenceError>;
  }
>()("@durablehooks/delivery/application/Issues") {
  static readonly layer = Layer.effect(
    Issues,
    Effect.gen(function* () {
      const issues = yield* IssueRepository;
      const listener = yield* IssueListener;

      const list = Effect.fn("Issues.list")(function* (query: ListIssuesQuery) {
        // One more than asked for says whether another page exists.
        const rows = yield* issues.list({
          limit: query.limit + 1,
          before: query.before,
          state: query.state,
        });
        const items = rows.slice(0, query.limit);
        const last = items.at(-1);
        // One more than the cap says whether there are more.
        const live = yield* issues.liveCount(countCap + 1);
        return {
          items,
          next: rows.length > query.limit && last ? last.id : null,
          live: { count: Math.min(live, countCap), more: live > countCap },
        };
      });

      const get = Effect.fn("Issues.get")(function* (id: IssueId) {
        yield* Effect.annotateCurrentSpan({ "durablehooks.issue.id": id });
        const found = yield* issues.findById(id);
        if (Option.isNone(found)) {
          return yield* new IssueNotFound({ id });
        }
        return found.value;
      });

      const acknowledge = Effect.fn("Issues.acknowledge")(function* (
        id: IssueId,
        by: string,
      ) {
        const issue = yield* get(id);
        const now = yield* DateTime.now;
        const next = issue.acknowledgedBy(by, now);
        if (next === issue) {
          return issue;
        }
        const events = [IssueAcknowledged.of(next, by, now)];
        yield* issues.save(next, events);
        yield* listener.heard(events);
        return next;
      });

      const resolve = Effect.fn("Issues.resolve")(function* (
        id: IssueId,
        by: string,
      ) {
        const issue = yield* get(id);
        const resolution = {
          _tag: "ByHand" as const,
          at: yield* DateTime.now,
          by,
        };
        const next = issue.resolvedWith(resolution);
        if (next === issue) {
          return issue;
        }
        const events = [IssueResolved.of(next, resolution)];
        yield* issues.save(next, events);
        yield* listener.heard(events);
        return next;
      });

      return Issues.of({ list, get, acknowledge, resolve });
    }),
  );
}
