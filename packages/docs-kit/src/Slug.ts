/**
 * Heading ids: what `#…` a heading is linked to. They are made from the
 * heading's text the way GitHub makes them, so a link written by hand is
 * the one a reader would guess: lower case, words joined by `-`,
 * punctuation dropped. On one page, a second heading with the same text
 * gets `-1`, a third `-2`.
 *
 * An id depends only on the headings before it on the page, so adding a
 * heading lower down never moves a link to one above it.
 */

/** The slug of one text, unique or not. Never empty. */
export const slug = (text: string): string => {
  const made = text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return made === "" ? "section" : made;
};

/**
 * A maker of unique slugs for one page. `reserved` are ids the page has
 * already, such as the layout's own, which no heading may take.
 */
export const slugger = (
  reserved: Iterable<string> = [],
): ((text: string) => string) => {
  const taken = new Set(reserved);
  return (text) => {
    const base = slug(text);
    let candidate = base;
    for (let count = 1; taken.has(candidate); count++) {
      candidate = `${base}-${count}`;
    }
    taken.add(candidate);
    return candidate;
  };
};
