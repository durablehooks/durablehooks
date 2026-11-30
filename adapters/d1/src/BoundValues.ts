/**
 * How many values one statement on D1 may bind, and the reads that keep
 * under it.
 *
 * D1 refuses a statement that binds more than 100 values, and Bun's SQLite,
 * which the tests run on, allows thousands: a read by a list that grows with
 * its input (an `IN (...)` of a person's workspaces) would pass every test
 * and fail deployed. So such a read is split into statements that each bind
 * fewer, leaving room for the statement's own values, and run one after
 * another. Each is a read on its own; D1 holds no transaction to join them,
 * and none is needed to list what exists.
 */
import { Effect } from "effect";

/** The most values a D1 statement binds. */
export const maxBoundValues = 100;

/** How many items of a list one statement takes, leaving room for others. */
export const perStatement = maxBoundValues - 10;

/** `items` in runs of at most `perStatement`, in their order. None for none. */
export const chunks = <A>(items: ReadonlyArray<A>): Array<ReadonlyArray<A>> => {
  const result: Array<ReadonlyArray<A>> = [];
  for (let start = 0; start < items.length; start += perStatement) {
    result.push(items.slice(start, start + perStatement));
  }
  return result;
};

/**
 * Runs `read` once per run of `items`, one after another, and joins what
 * each answers in order. Nothing is run for no items.
 */
export const readAll = <A, B, E, R>(
  items: ReadonlyArray<A>,
  read: (chunk: ReadonlyArray<A>) => Effect.Effect<ReadonlyArray<B>, E, R>,
): Effect.Effect<ReadonlyArray<B>, E, R> =>
  Effect.map(Effect.forEach(chunks(items), read), (answers) => answers.flat());
