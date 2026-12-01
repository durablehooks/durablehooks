/**
 * The port through which use cases read issues and store what a person
 * does to one. What an attempt does to issues is stored with the attempt,
 * in its transaction (`DeliveryRepository.recordAttempt`), not here.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type Effect, type Option } from "effect";
import type { DeliveryId } from "../domain/DeliveryId.ts";
import type { Issue } from "../domain/Issue.ts";
import type { IssueEvent } from "../domain/IssueEvent.ts";
import type { IssueId } from "../domain/IssueId.ts";
import type { LiveIssue } from "../domain/IssueStep.ts";
import type { IssueFilter } from "./IssuePage.ts";

export class IssueRepository extends Context.Service<
  IssueRepository,
  {
    /**
     * Every issue of `destination` that is not resolved, and of each
     * whether `delivery` is among the deliveries it counted. They are few:
     * one per kind of failure at most.
     */
    readonly liveOf: (
      destination: string,
      delivery: DeliveryId,
    ) => Effect.Effect<ReadonlyArray<LiveIssue>, PersistenceError>;

    readonly findById: (
      id: IssueId,
    ) => Effect.Effect<Option.Option<Issue>, PersistenceError>;

    /**
     * The newest opened first, at most `limit`. With `before`, only issues
     * opened before that one; with `state`, only those it names.
     */
    readonly list: (query: {
      readonly limit: number;
      readonly before: IssueId | undefined;
      readonly state: IssueFilter | undefined;
    }) => Effect.Effect<ReadonlyArray<Issue>, PersistenceError>;

    /** How many issues are live now, but no more than `limit`. */
    readonly liveCount: (
      limit: number,
    ) => Effect.Effect<number, PersistenceError>;

    /**
     * Stores an issue as a person left it, with the event that records it.
     * One resolved no longer keeps which deliveries it counted. Either all
     * of it is stored or none of it is.
     */
    readonly save: (
      issue: Issue,
      events: ReadonlyArray<IssueEvent>,
    ) => Effect.Effect<void, PersistenceError>;
  }
>()("@durablehooks/delivery/application/IssueRepository") {}
