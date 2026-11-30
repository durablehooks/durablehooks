/**
 * How many values one statement may bind, and the writes and reads that
 * keep under it.
 *
 * A Durable Object's SQLite refuses a statement that binds more than 100
 * values, failing it with `too many SQL variables` (Cloudflare's documented
 * limit of bound parameters per query; workerd answers the same locally,
 * which is how a webhook routed to six destinations came to be refused).
 * Bun's SQLite allows thousands, so code that passes every unit test can
 * still fail deployed; `BunDatabase` refuses past the same limit for that
 * reason. A multi-row insert binds a value per column of every row, and an
 * `IN (...)` list one per item, so either grows past the limit with its
 * input: they are split into statements that each stay under it.
 *
 * The statements are run in turn by whatever the caller gives, so inside a
 * transaction the caller holds they are still one write: all of them, or
 * none.
 */
import { getTableColumns, type Table } from "drizzle-orm";
import { Effect } from "effect";

/** The most values a Durable Object's SQLite binds in one statement. */
export const maxBoundParameters = 100;

/**
 * `items` in runs that each bind at most `maxBoundParameters` values, at
 * `perItem` each, in their order. None for none.
 */
export const chunks = <A>(
  items: ReadonlyArray<A>,
  perItem: number,
): Array<ReadonlyArray<A>> => {
  const size = Math.floor(maxBoundParameters / perItem);
  if (size < 1) {
    throw new Error(
      `One item binds ${perItem} values, more than a statement may bind (${maxBoundParameters})`,
    );
  }
  const result: Array<ReadonlyArray<A>> = [];
  for (let start = 0; start < items.length; start += size) {
    result.push(items.slice(start, start + size));
  }
  return result;
};

/**
 * How many values a row of `table` binds at most: one per column. A column
 * a row leaves out is written as a literal `null`, which binds nothing
 * (`change_log`'s `seq`), so this may overcount, and never undercounts.
 */
export const columnsOf = (table: Table): number =>
  Object.keys(getTableColumns(table)).length;

/**
 * Runs `write` once per run of `rows`, each run small enough that a
 * multi-row insert of it into `table` stays under the limit, one after
 * another, in order. Nothing is run for no rows. Give it the transaction's
 * insert, so the runs are written together or not at all:
 *
 * ```ts
 * yield* BoundParameters.insertAll(deliveries, rows, (run) =>
 *   tx.insert(deliveries).values(run),
 * )
 * ```
 */
export const insertAll = <Row, E, R>(
  table: Table,
  rows: ReadonlyArray<Row>,
  write: (run: Array<Row>) => Effect.Effect<unknown, E, R>,
): Effect.Effect<void, E, R> =>
  Effect.forEach(chunks(rows, columnsOf(table)), (run) => write([...run]), {
    discard: true,
  });
