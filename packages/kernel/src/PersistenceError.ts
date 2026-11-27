/**
 * A store could not complete an operation: the database refused a statement,
 * a connection dropped, a row did not have the shape its table promises.
 *
 * Every repository port fails with this one error, whatever database is
 * behind it, so use cases never learn which adapter they run on. The caller
 * usually cannot repair it. It is typed anyway so that an entry point can
 * answer "try again later" instead of crashing.
 */
import { Effect, Schema } from "effect";

export class PersistenceError extends Schema.TaggedError<PersistenceError>()(
  "PersistenceError",
  {
    /** The port method that failed, such as `RequestRepository.add`. */
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {}

/**
 * Makes every failure of a repository method a `PersistenceError` naming
 * that method: a refused statement, a dropped connection, a row that does
 * not decode.
 */
export const failAs = (operation: string) =>
  Effect.mapError(
    (cause: unknown) => new PersistenceError({ operation, cause }),
  );
