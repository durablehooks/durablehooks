/**
 * Search, as data and pure functions: the index the build writes, and the
 * matching the browser runs over it. One module for both, so the shape the
 * build writes is the shape the script reads.
 *
 * The index has one entry per section of a page (a stretch under one
 * heading, `Manifest.Section`), as a compact tuple. A query matches an
 * entry when every word of it begins a word of the entry, in its page's
 * title, its heading or its text. An entry ranks by where its words were
 * found: the page's title counts most (for the page's first entry only),
 * then the heading, then the text, and a whole word counts a little more
 * than the start of one. Equal scores keep reading order.
 *
 * This module imports nothing at run time, so the browser script that
 * uses it stays small: no Effect, no Schema, no fuzzy matcher.
 */
import type { Manifest } from "./Manifest.ts";

/**
 * One section: its page's title, its heading (`""` for the part before a
 * page's first heading), its address with the heading's fragment, and its
 * text.
 */
export type Entry = readonly [
  page: string,
  heading: string,
  url: string,
  text: string,
];

/** The index as the build writes it: a version, and every entry. */
export interface SearchIndex {
  readonly version: 1;
  readonly entries: ReadonlyArray<Entry>;
}

/** The index of a compiled site, in reading order. */
export const buildIndex = (manifest: Manifest): SearchIndex => ({
  version: 1,
  entries: manifest.pages.flatMap((page) =>
    page.sections.map((section): Entry => [
      page.title,
      section.id === null ? "" : section.title,
      section.id === null ? page.path : `${page.path}#${section.id}`,
      section.text,
    ]),
  ),
});

/** Whether a value read from the network is an index this module reads. */
export const isIndex = (value: unknown): value is SearchIndex =>
  typeof value === "object" &&
  value !== null &&
  (value as { version?: unknown }).version === 1 &&
  Array.isArray((value as { entries?: unknown }).entries);

/** Lower case, accents dropped: how words are compared. */
const fold = (text: string): string =>
  text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/** The words of a text, folded: letters and digits, split at anything else. */
export const tokenize = (text: string): Array<string> =>
  fold(text).match(/[\p{L}\p{N}]+/gu) ?? [];

/** How much a word found in each place counts. */
const weights = { page: 8, heading: 4, text: 1 } as const;

/** What a match is worth when the word is whole, not the start of one. */
const wholeBonus = 0.5;

/** An entry's words, by where they are; worked out once per entry. */
interface Prepared {
  readonly entry: Entry;
  readonly page: ReadonlyArray<string>;
  readonly heading: ReadonlyArray<string>;
  readonly text: ReadonlyArray<string>;
}

const prepared = new WeakMap<Entry, Prepared>();

const prepare = (entry: Entry): Prepared => {
  const known = prepared.get(entry);
  if (known !== undefined) {
    return known;
  }
  const made = {
    entry,
    page: tokenize(entry[0]),
    heading: tokenize(entry[1]),
    text: tokenize(entry[3]),
  };
  prepared.set(entry, made);
  return made;
};

/** What one query word is worth in a list of words: 0 when it begins none. */
const worth = (
  words: ReadonlyArray<string>,
  query: string,
  weight: number,
): number => {
  let best = 0;
  for (const word of words) {
    if (word === query) {
      return weight + wholeBonus;
    }
    if (best === 0 && word.startsWith(query)) {
      best = weight;
    }
  }
  return best;
};

/** A stretch of text around a hit, cut into what comes before, the hit, and after. */
export interface Excerpt {
  readonly before: string;
  readonly hit: string;
  readonly after: string;
}

export interface Result {
  readonly page: string;
  readonly heading: string;
  readonly url: string;
  readonly score: number;
  /** Around the first hit in the text; the text's start when it has none. */
  readonly excerpt: Excerpt;
}

/**
 * The text around the first word that one of `words` begins, about
 * `length` characters of it, with `…` where it was cut.
 */
export const excerpt = (
  text: string,
  words: ReadonlyArray<string>,
  length = 120,
): Excerpt => {
  const folded = fold(text);
  let at = -1;
  let size = 0;
  // A word starts at the text's start or after a character that is not a
  // letter or a digit. Folding keeps one character for one only for text
  // without combining marks, which is what the positions below assume; a
  // text with them still gets an excerpt, from its start.
  const same = folded.length === text.length;
  if (same) {
    for (const word of words) {
      const found = new RegExp(
        `(^|[^\\p{L}\\p{N}])(${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`,
        "u",
      ).exec(folded);
      if (found !== null) {
        const start = found.index + (found[1]?.length ?? 0);
        if (at === -1 || start < at) {
          at = start;
          size = word.length;
        }
      }
    }
  }
  if (at === -1) {
    const cut = text.length > length;
    const head = text.slice(0, length);
    const space = head.search(/\s\S*$/);
    return {
      before: "",
      hit: "",
      after: cut
        ? `${(space > 0 ? head.slice(0, space) : head).trimEnd()}…`
        : text,
    };
  }
  const lead = Math.floor((length - size) / 3);
  // Cut between words, not inside one: forward to the next space at the
  // start, back to the last one at the end.
  let from = Math.max(0, at - lead);
  if (from > 0) {
    const space = text.slice(from, at).search(/\s/);
    from = space === -1 ? at : from + space + 1;
  }
  let to = Math.min(text.length, from + length);
  if (to < text.length) {
    const space = text.slice(at + size, to).search(/\s\S*$/);
    to = space === -1 ? to : at + size + space;
  }
  return {
    before: `${from > 0 ? "…" : ""}${text.slice(from, at)}`,
    hit: text.slice(at, at + size),
    after: `${text.slice(at + size, to)}${to < text.length ? "…" : ""}`,
  };
};

/**
 * The entries every word of the query begins a word of, best first, at
 * most `limit` of them.
 */
export const search = (
  index: SearchIndex,
  query: string,
  limit = 8,
): Array<Result> => {
  const words = tokenize(query);
  if (words.length === 0) {
    return [];
  }
  const scored: Array<{ readonly at: number; readonly result: Result }> = [];
  const pages = new Set<string>();
  index.entries.forEach((entry, at) => {
    const ready = prepare(entry);
    // A page's title is its first entry's to rank by. Its other sections
    // still match a word in it, but no more than one in their text would,
    // so "cli" finds the CLI page once, not each of its sections.
    const first = !pages.has(entry[0]);
    pages.add(entry[0]);
    let score = 0;
    for (const word of words) {
      const best = Math.max(
        worth(ready.page, word, first ? weights.page : weights.text),
        worth(ready.heading, word, weights.heading),
        worth(ready.text, word, weights.text),
      );
      if (best === 0) {
        return;
      }
      score += best;
    }
    scored.push({
      at,
      result: {
        page: entry[0],
        heading: entry[1],
        url: entry[2],
        score,
        excerpt: excerpt(entry[3], words),
      },
    });
  });
  return scored
    .sort((a, b) => b.result.score - a.result.score || a.at - b.at)
    .slice(0, limit)
    .map((each) => each.result);
};
