/**
 * Requests as the API answers them: the delivery context's, with the
 * check behind each verdict typed.
 *
 * The delivery context keeps a request's verdict as its caller gave it,
 * and the check (every step a person is shown) as JSON it does not read,
 * since it may not import the signatures context. This contract may, so
 * it types that JSON with `Check`'s Schema, and a client is given the
 * steps as values. Each class extends the delivery context's own, so
 * whatever takes a `ReceivedRequest` takes a `RequestDetail`.
 *
 * Additive only: a request with no verdict, and every answer from a
 * server before verdicts, reads as `verification: null`, `test: false`.
 */
import {
  RequestListItem,
  RequestPage,
} from "@durablehooks/delivery/application/RequestPage";
import { ReceivedRequest } from "@durablehooks/delivery/domain/ReceivedRequest";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Searched } from "@durablehooks/delivery/domain/SearchQuery";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import { Check } from "@durablehooks/signatures/domain/Check";
import { Effect, Schema } from "effect";

/**
 * A request's verdict: its status and mode, the reason's tag when it
 * failed, the scheme's name, and the check, step by step, with the whole
 * reason on its verdict.
 */
export class RequestVerification extends Verification.extend<RequestVerification>(
  "@durablehooks/api/RequestVerification",
)({ check: Check }) {}

/** A verdict field, typed: `null` where absent, as from a server before. */
export const VerificationField = Schema.NullOr(RequestVerification).pipe(
  Schema.withDecodingDefaultKey(Effect.succeed(null)),
  Schema.withConstructorDefault(Effect.succeed(null)),
);

/** One request with its headers, body and verdict. */
export class RequestDetail extends ReceivedRequest.extend<RequestDetail>(
  "@durablehooks/api/RequestDetail",
)({ verification: VerificationField }) {}

/** A request as a list shows it, with where its deliveries stand. */
export class RequestListEntry extends RequestListItem.extend<RequestListEntry>(
  "@durablehooks/api/RequestListEntry",
)({ verification: VerificationField }) {}

export const RequestListPage = Schema.Struct({
  items: Schema.Array(RequestListEntry),
  /**
   * Pass as `before` for the next page. `null` on the last page. With a
   * search (`q`), where the search goes on from, which may be past the
   * last item, or with no items at all.
   */
  next: Schema.NullOr(RequestId),
  /**
   * With a search only: how many requests this call searched (`rows`),
   * and the oldest it reached (`until`), `null` when it reached the
   * oldest there is. Absent without one, and from a server before search.
   */
  searched: Schema.optionalKey(Searched),
});
export type RequestListPage = typeof RequestListPage.Type;

/**
 * A value of the delivery context's as the API types it: its JSON form
 * read again with the API's Schema. The check is ours, written by the
 * environment's object from `Check`'s own Schema: one that does not read
 * is a defect.
 */
export const retype = <From extends Schema.Top, To extends Schema.Top>(
  from: From,
  to: To,
) => {
  const encode = Schema.encodeEffect(Schema.toCodecJson(from));
  const decode = Schema.decodeUnknownEffect(Schema.toCodecJson(to));
  return (value: From["Type"]) =>
    encode(value).pipe(Effect.flatMap(decode), Effect.orDie);
};

/** A request as the API answers it. */
export const detailOf = retype(ReceivedRequest, RequestDetail);

/** A page of requests as the API answers it. */
export const pageOf = retype(RequestPage, RequestListPage);
