/**
 * A search of an environment's requests, as a person types it, and the
 * bounds a search is held to. One parser, here, for the API, `dh` and the
 * dashboard, so each says the same of the same text.
 *
 * The language is small on purpose. Terms are separated by spaces, and a
 * request matches when every term does:
 *
 * - `path:value`: the JSON body's field at `path` (`FieldPath.ts`) equals
 *   `value`, exactly: as a string, or as the JSON number or boolean it
 *   spells (`amount:1200` matches `1200`, `1200.0` and `"1200"`;
 *   `paid:true` matches `true` and `"true"`).
 * - `header.name:value`: the header `name` contains `value`, ignoring
 *   case.
 * - a bare word, or `"quoted text"`: the body's text or any header's name
 *   or value contains it, ignoring case.
 *
 * A value may be quoted (`customer.name:"Acme Inc"`). Nothing else: no
 * OR, no negation, no wildcards, no ranges. A term with a colon is a
 * field, so text with a colon is searched in quotes. Anything that does
 * not read is refused with the term and why, never guessed at.
 *
 * Every request a search reads may hold a body of up to 5 MiB, and the
 * object that searches also answers ingest. So a call reads at most
 * `scanRows` requests, newest first, after the list's other filters; at
 * most the first `bodyBytes` of each body; and no more than `scanBytes` of
 * bodies in all. It says how far it got, and the next call goes on from
 * there (`RequestPage`'s `searched`).
 */
import { Result, Schema } from "effect";
import { FieldPath } from "./FieldPath.ts";
import { RequestId } from "./RequestId.ts";

/** The longest search, in characters. */
export const maxLength = 500;

/** The most terms a search may have. */
export const maxTerms = 8;

/** The longest text or value of one term, in characters. */
export const maxTermLength = 200;

/** The most requests one call searches. */
export const scanRows = 2000;

/**
 * How much of each body is searched, in bytes: the first 256 KiB of its
 * text, and a field only of a body no larger, since a body cut short is
 * not JSON. Webhooks are rarely past a few dozen KiB.
 */
export const bodyBytes = 256 * 1024;

/** The most body bytes one call searches, `bodyBytes` at most of each. */
export const scanBytes = 32 * 1024 * 1024;

/** How many requests are read and searched at a time, within one call. */
export const chunkRows = 250;

const termText = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(maxTermLength),
);

/** A header's name as HTTP allows it (a token), lower case. */
const headerName = Schema.String.check(
  Schema.isPattern(/^[!#$%&'*+.^_`|~0-9a-z-]+$/),
  Schema.isMaxLength(maxTermLength),
);

/** Text anywhere in the body or the headers. */
export const TextTerm = Schema.TaggedStruct("Text", { text: termText });
export type TextTerm = typeof TextTerm.Type;

/** A field of the JSON body equal to a value. */
export const FieldTerm = Schema.TaggedStruct("Field", {
  path: FieldPath,
  value: termText,
});
export type FieldTerm = typeof FieldTerm.Type;

/** A header containing a value. */
export const HeaderTerm = Schema.TaggedStruct("Header", {
  name: headerName,
  value: termText,
});
export type HeaderTerm = typeof HeaderTerm.Type;

export const SearchTerm = Schema.Union([TextTerm, FieldTerm, HeaderTerm]);
export type SearchTerm = typeof SearchTerm.Type;

/** A search: one term at least, `maxTerms` at most. */
export const SearchTerms = Schema.Array(SearchTerm).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(maxTerms),
);
export type SearchTerms = typeof SearchTerms.Type;

/** How far one call searched. */
export const Searched = Schema.Struct({
  /** How many requests it read, after the list's other filters. */
  rows: Schema.Int,
  /**
   * The oldest request it searched up to, where the next call goes on
   * from (the page's `next`); `null` when it reached the oldest request.
   */
  until: Schema.NullOr(RequestId),
});
export type Searched = typeof Searched.Type;

/** Why some text is not a search: the term at fault, and what to write. */
export interface Refusal {
  /** The term as it was written; empty when the fault is the whole search. */
  readonly term: string;
  readonly message: string;
}

// Plain answers, not narrowings: the text is said back either way.
const isPath: (text: string) => boolean = Schema.is(FieldPath);
const isHeaderName: (text: string) => boolean = Schema.is(headerName);
const isSpace = (char: string | undefined) =>
  char !== undefined && /\s/.test(char);

const refuse = (term: string, message: string) =>
  Result.fail<Refusal>({ term, message });

const tooLong = (term: string) =>
  refuse(
    term,
    `"${term.slice(0, 40)}…" is longer than a term may be (${maxTermLength} characters)`,
  );

/** One term as written, and what it reads as. */
const readTerm = (
  raw: string,
  quoted: { readonly whole: boolean; readonly value: string | undefined },
): Result.Result<SearchTerm, Refusal> => {
  if (quoted.whole) {
    const text = raw.slice(1, -1);
    if (text.trim() === "") {
      return refuse(
        raw,
        `${raw} searches for nothing: put text between the quotes`,
      );
    }
    return text.length > maxTermLength
      ? tooLong(raw)
      : Result.succeed({ _tag: "Text", text });
  }
  const colon = raw.indexOf(":");
  if (colon < 0) {
    return raw.length > maxTermLength
      ? tooLong(raw)
      : Result.succeed({ _tag: "Text", text: raw });
  }
  const name = raw.slice(0, colon);
  const value = quoted.value ?? raw.slice(colon + 1);
  if (name === "") {
    return refuse(
      raw,
      `"${raw}" has nothing before its colon: write path:value, or put it in quotes to search for the text`,
    );
  }
  if (value === "") {
    return refuse(
      raw,
      `"${raw}" has nothing after its colon: write ${name}:value, with the value in quotes if it has spaces`,
    );
  }
  if (value.length > maxTermLength) {
    return tooLong(raw);
  }
  if (name.toLowerCase().startsWith("header.")) {
    const header = name.slice("header.".length).toLowerCase();
    return isHeaderName(header)
      ? Result.succeed({ _tag: "Header", name: header, value })
      : refuse(
          raw,
          `"${name.slice("header.".length)}" is not a header's name: write header.name:value, such as header.x-github-event:push`,
        );
  }
  return isPath(name)
    ? Result.succeed({ _tag: "Field", path: name, value })
    : refuse(
        raw,
        `"${name}" is not a field's path: use dotted keys of letters, digits, _ and -, with [n] for an index (data.object.id), or put the term in quotes to search for the text`,
      );
};

/**
 * The terms of a search, in the order written: `undefined` for nothing but
 * spaces, or the first term that does not read and why.
 */
export const parse = (
  input: string,
): Result.Result<SearchTerms | undefined, Refusal> => {
  const text = input.trim();
  if (text === "") {
    return Result.succeed(undefined);
  }
  if (text.length > maxLength) {
    return refuse("", `A search is at most ${maxLength} characters`);
  }
  const terms: Array<SearchTerm> = [];
  let at = 0;
  while (at < text.length) {
    if (isSpace(text[at])) {
      at += 1;
      continue;
    }
    const start = at;
    let whole = false;
    let value: string | undefined;
    if (text[at] === '"') {
      const close = text.indexOf('"', at + 1);
      if (close < 0) {
        return refuse(
          text.slice(start),
          `${text.slice(start)} has no closing quote`,
        );
      }
      whole = true;
      at = close + 1;
    } else {
      while (at < text.length && !isSpace(text[at])) {
        if (text[at] === '"') {
          const colon = text.indexOf(":", start);
          if (colon !== at - 1) {
            const word = text.slice(start).split(/\s/)[0] ?? "";
            return refuse(
              word,
              `${word} has a quote inside it: quotes go around a whole term, or around the value after a colon`,
            );
          }
          const close = text.indexOf('"', at + 1);
          if (close < 0) {
            return refuse(
              text.slice(start),
              `${text.slice(start)} has no closing quote`,
            );
          }
          value = text.slice(at + 1, close);
          at = close + 1;
          break;
        }
        at += 1;
      }
    }
    if (at < text.length && !isSpace(text[at])) {
      const word = text.slice(start).split(/\s/)[0] ?? "";
      return refuse(
        word,
        `${word} goes on after its closing quote: put a space after it`,
      );
    }
    const read = readTerm(text.slice(start, at), { whole, value });
    if (Result.isFailure(read)) {
      return Result.fail(read.failure);
    }
    terms.push(read.success);
  }
  if (terms.length > maxTerms) {
    return refuse(
      "",
      `A search has at most ${maxTerms} terms; this one has ${terms.length}`,
    );
  }
  return Result.succeed(terms);
};

/** Text as a term writes it: bare when it can be, else in quotes. */
const written = (text: string): string =>
  text === "" || /[\s":]/.test(text) ? `"${text}"` : text;

/** A value after a colon: bare when it can be, else in quotes. */
const writtenValue = (value: string): string =>
  /[\s"]/.test(value) ? `"${value}"` : value;

/** A term as it is written, so it reads back as itself. */
export const format = (term: SearchTerm): string => {
  switch (term._tag) {
    case "Text":
      return written(term.text);
    case "Field":
      return `${term.path}:${writtenValue(term.value)}`;
    case "Header":
      return `header.${term.name}:${writtenValue(term.value)}`;
  }
};

/** A search as it is written, each term once read and written again. */
export const formatAll = (terms: SearchTerms): string =>
  terms.map(format).join(" ");

const jsonNumber = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/** The number a field's value spells as JSON would, if it spells one. */
export const numberOf = (value: string): number | undefined => {
  if (!jsonNumber.test(value)) return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
};

/** The boolean a field's value spells, if it spells one. */
export const booleanOf = (value: string): boolean | undefined =>
  value === "true" ? true : value === "false" ? false : undefined;

/**
 * Text as a `LIKE` pattern that finds it anywhere: `%` and `_` taken as
 * themselves, escaped with `\`.
 */
export const containing = (text: string): string =>
  `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
