/**
 * A page of issues, the query that asks for one, and what may be asked of
 * one by hand. The shapes the API serves and its clients read, in their own
 * module so they need not load the use case that answers them.
 */
import { Schema } from "effect";
import { Issue } from "../domain/Issue.ts";
import { IssueId } from "../domain/IssueId.ts";
import { countCap } from "./DeliveryCount.ts";
import { PageSize } from "./PageSize.ts";

/**
 * Which issues a list shows: those in one state, or `live`, those not
 * resolved (open and acknowledged alike).
 */
export const IssueFilter = Schema.Literals([
  "open",
  "acknowledged",
  "resolved",
  "live",
]);
export type IssueFilter = typeof IssueFilter.Type;

export const ListIssuesQuery = Schema.Struct({
  limit: PageSize,
  /** Return only issues opened before this one. */
  before: Schema.optional(IssueId),
  /** Return only issues in this state; every one when left out. */
  state: Schema.optional(IssueFilter),
});
export type ListIssuesQuery = typeof ListIssuesQuery.Type;

/**
 * How many issues are live (open or acknowledged) now, up to `countCap`:
 * "3", or with `more`, "100+". What the sidebar's badge says.
 */
export const LiveIssues = Schema.Struct({
  count: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: countCap })),
  more: Schema.Boolean,
});
export type LiveIssues = typeof LiveIssues.Type;

/** Issues, the newest opened first, and how many are live now. */
export const IssuePage = Schema.Struct({
  items: Schema.Array(Issue),
  /** Pass as `before` for the next page. `null` on the last page. */
  next: Schema.NullOr(IssueId),
  /** Every live issue of the environment, whatever the page holds. */
  live: LiveIssues,
});
export type IssuePage = typeof IssuePage.Type;
