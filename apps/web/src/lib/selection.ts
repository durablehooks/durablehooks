/**
 * Which row of a list is selected, and which J and K move to, for a list
 * that opens a row's detail in a panel beside it (`#ui/split`). The
 * dashboard's Requests and Deliveries and the control plane's Canary all
 * move the same way, so the rule is written once, here, as plain data.
 *
 * A row is its own key and what it opens (`opens`): on Requests the two
 * are the request's identifier; on Deliveries a row is a delivery and opens
 * its request, so two rows may open the same thing. What is open is in the
 * list's address; the row the person last moved to or opened (`cursor`) is
 * theirs to keep, and tells such rows apart.
 */

export interface Row {
  /** The row's own key, unique in the list. */
  readonly key: string;
  /** What the row opens in the panel. */
  readonly opens: string;
}

/**
 * The row selected: the cursor's, while it opens what is open (or nothing
 * is open); else the first row that opens what is open; else none.
 */
export const selected = <R extends Row>(
  rows: ReadonlyArray<R>,
  open: string | undefined,
  cursor: string | null,
): R | undefined => {
  const atCursor = rows.find((row) => row.key === cursor);
  if (atCursor !== undefined && (open === undefined || atCursor.opens === open))
    return atCursor;
  return open === undefined
    ? undefined
    : rows.find((row) => row.opens === open);
};

/**
 * The row J (`1`) or K (`-1`) moves to: the next or previous of the one
 * selected, and from nothing the first row, either way. It stops at either
 * end, rather than wrapping round: the end of a page is where the pager is.
 */
export const step = <R extends Row>(
  rows: ReadonlyArray<R>,
  open: string | undefined,
  cursor: string | null,
  by: 1 | -1,
): R | undefined => {
  const from = selected(rows, open, cursor);
  if (from === undefined) return rows[0];
  const index = rows.indexOf(from) + by;
  return rows[Math.min(Math.max(index, 0), rows.length - 1)];
};
