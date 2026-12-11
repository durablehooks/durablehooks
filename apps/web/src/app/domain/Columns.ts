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
 *
 * A cell shows its value as the delivery context's `shown` says, the rule
 * `dh requests list --field` keeps too: a string without its quotes,
 * `null` faint and apart from the `—` of nothing at the path, an object or
 * array as JSON (`cell`).
 */
import {
  FieldPath,
  maxFields,
  shown,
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

/**
 * What a column's cell shows of a row's value, and what its title says:
 * the same text, or for nothing at the path, that there is nothing there.
 * `faint` for JSON's `null` and an empty cell, `empty` for nothing at
 * the path, `json` for an object or array, which is set in monospace.
 */
export const cell = (
  path: string,
  value: string | null,
): {
  readonly text: string;
  readonly title: string;
  readonly faint: boolean;
  readonly empty: boolean;
  readonly json: boolean;
} => {
  const read = shown(value);
  switch (read.kind) {
    case "Missing":
      return {
        text: "—",
        title: `Nothing at ${path}`,
        faint: true,
        empty: true,
        json: false,
      };
    case "Null":
      return {
        text: "null",
        title: "null",
        faint: true,
        empty: false,
        json: false,
      };
    case "Text":
      return {
        text: read.text,
        title: read.text,
        faint: false,
        empty: false,
        json: false,
      };
    case "Json":
      return {
        text: read.text,
        title: read.text,
        faint: false,
        empty: false,
        json: true,
      };
  }
};
