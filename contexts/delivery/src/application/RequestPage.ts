/**
 * A page of requests, each with where its deliveries stand, and the query
 * that asks for one. The shape the API serves and its clients read, in its
 * own module so they need not load the use case that reads it.
 */
import { RequestOrigin } from "../domain/RequestOrigin.ts";
import { Effect, Schema } from "effect";
import { DeliveriesFilter } from "../domain/DeliveriesFilter.ts";
import { DeliveryCounts, SingleDelivery } from "../domain/DeliveryCounts.ts";
import { FieldPaths, FieldValues } from "../domain/FieldPath.ts";
import { ReceivedRequestSummary } from "../domain/ReceivedRequest.ts";
import { RequestId } from "../domain/RequestId.ts";
import { Searched, SearchTerms } from "../domain/SearchQuery.ts";
import { isHeld, VerificationFilter } from "../domain/Verification.ts";
import { PageSize } from "./PageSize.ts";

export const ListRequestsQuery = Schema.Struct({
  limit: PageSize,
  /** Return only requests older than this one. */
  before: Schema.optional(RequestId),
  /** Return only requests from this source. */
  source: Schema.optional(Schema.String),
  origin: Schema.optional(RequestOrigin),
  /** Return only requests whose deliveries are in this state. */
  deliveries: Schema.optional(DeliveriesFilter),
  /**
   * Return only requests with this verdict: `verified`, `failed` (held or
   * not), or `none`, not checked.
   */
  verification: Schema.optional(VerificationFilter),
  /** Return only requests received at or after this time. */
  since: Schema.optional(Schema.DateTimeUtc),
  /**
   * Read these paths from each row's JSON body (`FieldPath.ts`), at most
   * three, as its `fields`.
   */
  fields: Schema.optional(FieldPaths),
  /**
   * Return only requests every term matches (`SearchQuery.ts`), searching
   * a bounded number of the newest at a time: the page says how far.
   */
  search: Schema.optional(SearchTerms),
});
export type ListRequestsQuery = typeof ListRequestsQuery.Type;

/**
 * A request as a list shows it: its summary, and where its deliveries
 * stand. The counts are read when the list is, because deliveries go on
 * changing after the request, which never does.
 */
export class RequestListItem extends Schema.Class<RequestListItem>(
  "@durablehooks/delivery/RequestListItem",
)({
  ...ReceivedRequestSummary.fields,
  deliveries: DeliveryCounts,
  /** Omitted on fan-out, capture only and older servers. */
  singleDelivery: Schema.optionalKey(SingleDelivery),
  /**
   * The value at each path the list asked for (`fields`), as compact JSON
   * text, cut to 200 characters: `null` where the body has nothing there
   * or is not JSON. Empty when none was asked for, and from a server
   * before columns were.
   */
  fields: FieldValues.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed({})),
    Schema.withConstructorDefault(Effect.succeed({})),
  ),
}) {
  /** Failed verification under `enforce`, so given no delivery. */
  get held(): boolean {
    return isHeld(this.verification);
  }
}

export const RequestPage = Schema.Struct({
  items: Schema.Array(RequestListItem),
  /**
   * Pass as `before` for the next page. `null` on the last page. With a
   * search, where the next call goes on from, which may be past the last
   * item, or with no items at all, when the search stopped at its bounds.
   */
  next: Schema.NullOr(RequestId),
  /** With a search only: how far this call searched. */
  searched: Schema.optionalKey(Searched),
});
export type RequestPage = typeof RequestPage.Type;
