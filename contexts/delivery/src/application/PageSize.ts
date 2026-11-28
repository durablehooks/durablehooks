/**
 * How long a page of a list may be. One limit for every list the context
 * serves, so the API, `dh` and the dashboard can name it without loading a
 * use case.
 */
import { Schema } from "effect";

/** The largest page a list returns, whatever the caller asks for. */
export const maxPageSize = 100;

/** How many items a caller may ask for in one page. */
export const PageSize = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: maxPageSize }),
);
