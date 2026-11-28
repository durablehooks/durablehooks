/**
 * A `dh login` code, as a person types it and as a terminal prints it.
 */

/** The sign-in system takes a code with or without its dash, in any case. */
export const normalize = (text: string): string =>
  text.replace(/[^a-z0-9]/gi, "").toUpperCase();

/** A code as a terminal prints it: `ABCD-EFGH`. */
export const pretty = (code: string): string =>
  code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
