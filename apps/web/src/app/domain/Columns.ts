/**
 * The columns the Requests screen shows from each webhook's JSON body, as
 * its address carries them: `?columns=data.object.amount,type`, the paths
 * separated by commas, as the API takes them (`fields`). A link to a list
 * shows the same columns.
 *
 * What the address says is read leniently, as a person may have edited
 * it: a path the API would refuse is passed over, each is kept once, and
 * no more than three. A path typed into the Columns control is checked
 * strictly, and told why it is refused (`refusal`).
 */
import {
  FieldPath,
  maxFields,
  split,
} from "@durablehooks/delivery/domain/FieldPath";
import { Schema } from "effect";

const matches = Schema.is(FieldPath);
/** Whether a path may be read: a plain answer, not a narrowing. */
const isPath = (text: string): boolean => matches(text);

/** The most columns a list shows. */
export const max = maxFields;

/** The paths the address names, each once, in its order, at most three. */
export const chosen = (text: string | undefined): ReadonlyArray<string> =>
  [...new Set(split(text ?? ""))].filter(isPath).slice(0, max);

/** The address's form of the paths: `undefined` for none. */
export const inAddress = (paths: ReadonlyArray<string>): string | undefined =>
  paths.length === 0 ? undefined : paths.join(",");

/**
 * Why a path typed in cannot be added to `current`, or `null` when it can.
 * An empty one is no path at all, and is said so too.
 */
export const refusal = (
  path: string,
  current: ReadonlyArray<string>,
): string | null => {
  if (path === "") {
    return "Type a path into the body, such as data.object.amount.";
  }
  if (!isPath(path)) {
    return "Use dotted keys of letters, digits, _ and -, with [0] for an index: data.object.amount.";
  }
  if (current.includes(path)) {
    return "That column is shown already.";
  }
  if (current.length >= max) {
    return `At most ${max} columns. Remove one to add another.`;
  }
  return null;
};
