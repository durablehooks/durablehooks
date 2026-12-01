/**
 * The search a list of requests is narrowed by (`q`), as the API takes it:
 * one query parameter of text, read with the delivery context's parser
 * (`SearchQuery.ts`), so the API, `dh` and the dashboard read the same
 * text the same way.
 *
 * The endpoint takes the parameter as a plain string and the API Worker
 * reads it with `read`, after access, so a search it refuses is answered
 * 400 with `InvalidSearch`, which names the term and says what to write
 * instead: a Schema refusing it would answer an empty 400. `dh` reads its
 * `--search` the same way before it asks.
 */
import {
  parse,
  type SearchTerms,
} from "@durablehooks/delivery/domain/SearchQuery";
import { Result, Schema } from "effect";

/** A search that does not read. */
export class InvalidSearch extends Schema.TaggedError<InvalidSearch>()(
  "InvalidSearch",
  {
    /** The term refused, as it was written; empty when it is the whole search. */
    term: Schema.String,
    message: Schema.String,
  },
) {}

/** The terms of `text`: `undefined` for none, or why it does not read. */
export const read = (
  text: string | undefined,
): Result.Result<SearchTerms | undefined, InvalidSearch> =>
  Result.mapError(
    parse(text ?? ""),
    (refusal) => new InvalidSearch({ ...refusal }),
  );
