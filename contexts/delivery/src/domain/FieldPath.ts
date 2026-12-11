/**
 * A field of a request's JSON body, named by a path a person types
 * (`data.object.amount`, `items[0].id`), which a list of requests shows as
 * a column of its own: the value at that path in each row's body.
 *
 * A path is dotted keys of letters, digits, `_` and `-`, each optionally
 * followed by array indexes (`[0]`), and may start with an index for a
 * body that is an array. Nothing else: no wildcards, no quoting, no
 * expressions, so a path is never more than a lookup, and the database is
 * given it in its own path syntax with every key quoted (`jsonPath`).
 *
 * The value is read where the body is stored, for the rows of one page
 * only, as compact JSON text (`"usd"`, `1200`, `{"a":1}`), cut to
 * `maxValueLength` characters with an ellipsis: a column is a glance, and
 * the request's own page has the rest.
 *
 * That JSON text is what the API answers, and `--json` prints. What a
 * person is shown of it is decided once (`shown`), for the dashboard's
 * cell and `dh`'s list alike: a string without its quotes, `null` told
 * apart from a path with nothing at it, and an object or array as JSON.
 */
import { Schema } from "effect";

/** The most columns a list may ask for. */
export const maxFields = 3;

/** The longest path, in characters. */
export const maxLength = 100;

/** The longest value shown, in characters, its ellipsis included. */
export const maxValueLength = 200;

const key = "[A-Za-z0-9_-]+";
const index = "\\[\\d{1,6}\\]";
const pattern = new RegExp(`^(?:${key}|${index})(?:\\.${key}|${index})*$`);

export const FieldPath = Schema.String.check(
  Schema.isMaxLength(maxLength, {
    message: `Expected a path of at most ${maxLength} characters`,
  }),
  Schema.isPattern(pattern, {
    message:
      "Expected a path of dotted keys of letters, digits, _ and -, with [n] for an index: data.object.amount",
  }),
);
export type FieldPath = typeof FieldPath.Type;

/** At most `maxFields` paths, none twice. */
export const FieldPaths = Schema.Array(FieldPath).check(
  Schema.isMaxLength(maxFields, {
    message: `Expected at most ${maxFields} paths`,
  }),
  Schema.makeFilter((paths) => new Set(paths).size === paths.length, {
    expected: "each path once",
  }),
);
export type FieldPaths = typeof FieldPaths.Type;

/**
 * The path in SQLite's JSON path syntax: `$."data"."object"."amount"`,
 * `$."items"[0]`. Each key is quoted, so one with a `-` reads as a key.
 */
export const jsonPath = (path: FieldPath): string =>
  `$${path.replace(
    /([A-Za-z0-9_-]+)|(\[\d+\])|\./g,
    (_: string, name: string | undefined, at: string | undefined) =>
      name !== undefined ? `."${name}"` : (at ?? ""),
  )}`;

/** A value cut to `maxValueLength` characters, with an ellipsis if it was. */
export const capped = (text: string): string =>
  text.length > maxValueLength ? `${text.slice(0, maxValueLength - 1)}…` : text;

/**
 * Paths as an address or a query string carries them, comma-separated
 * (no path holds a comma): each trimmed, the empty ones dropped.
 */
export const split = (text: string): ReadonlyArray<string> =>
  text
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");

/** The values read for one row: each path asked for, and its value or `null`. */
export const FieldValues = Schema.Record(
  Schema.String,
  Schema.NullOr(Schema.String),
);
export type FieldValues = typeof FieldValues.Type;

/**
 * A field's value as a person is shown it: nothing at the path
 * (`Missing`), JSON's `null` (`Null`), a string, number or boolean as its
 * text (`Text`, `cus_Qe81` not `"cus_Qe81"`), or an object or array as its
 * compact JSON (`Json`).
 */
export type Shown =
  | { readonly kind: "Missing" }
  | { readonly kind: "Null" }
  | { readonly kind: "Text"; readonly text: string }
  | { readonly kind: "Json"; readonly text: string };

const parsed = (text: string): { readonly value: unknown } | null => {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return null;
  }
};

const ellipsis = "…";

/**
 * Where the last whole escape of a JSON string's inside ends: `inside`
 * with an escape the cut left half of (`\`, `\u00`) taken off its end.
 */
const wholeEscapes = (inside: string): string => {
  let at = 0;
  while (at < inside.length) {
    if (inside[at] !== "\\") {
      at += 1;
      continue;
    }
    const length = inside[at + 1] === "u" ? 6 : 2;
    if (at + length > inside.length) {
      return inside.slice(0, at);
    }
    at += length;
  }
  return inside;
};

/**
 * The text of a JSON string that was cut short, so has no closing quote:
 * what a whole one's would be as far as it goes, its escapes read, with
 * the ellipsis the cut left. Text that still cannot be read is shown as
 * it is, without its opening quote.
 */
const cutText = (value: string): string => {
  const inside = value.endsWith(ellipsis)
    ? value.slice(1, -ellipsis.length)
    : value.slice(1);
  const read = parsed(`"${wholeEscapes(inside)}"`);
  return read !== null && typeof read.value === "string"
    ? `${read.value}${ellipsis}`
    : value.slice(1);
};

/**
 * What is shown of a field's value as the list reads it (`null` where the
 * body has nothing at the path). A value cut at `maxValueLength` is no
 * longer JSON: a string's is shown as its text as far as it goes, with
 * its ellipsis; anything else cut is shown as the JSON it was.
 */
export const shown = (value: string | null): Shown => {
  if (value === null) {
    return { kind: "Missing" };
  }
  const read = parsed(value);
  if (read === null) {
    return value.startsWith('"')
      ? { kind: "Text", text: cutText(value) }
      : { kind: "Json", text: value };
  }
  const json = read.value;
  if (json === null) {
    return { kind: "Null" };
  }
  if (typeof json === "string") {
    return { kind: "Text", text: json };
  }
  if (typeof json === "number" || typeof json === "boolean") {
    return { kind: "Text", text: value };
  }
  return { kind: "Json", text: value };
};
