/**
 * A label someone else chose, made safe to print in a terminal.
 *
 * A machine's name is whatever its `dh listen` sent: any text of 1 to 64
 * characters, and anyone who may listen to an environment may choose it.
 * `dh` prints it to the other members of the workspace (`dh environments
 * list`, `dh listener`, the line that says who took over), and a terminal
 * obeys control characters: a newline forges a row, an escape sequence
 * recolours, moves the cursor or rewrites what was printed before.
 *
 * So every control character is replaced before such a label is printed:
 * the C0 set (newline and escape among them), delete, and the C1 set,
 * which some terminals read as the start of a sequence too. A name
 * without any prints as it is. It is done here, where it is printed, so
 * names already stored are covered; `--json` needs none of it, since JSON
 * escapes them itself.
 */

/** What a control character is printed as. */
export const replacement = "�";

// C0, DEL and C1. Written by code point: the characters themselves do not
// belong in a source file.
const control = /[\u0000-\u001F\u007F-\u009F]/g;

/** `label` with every control character replaced. */
export const printable = (label: string): string =>
  label.replace(control, replacement);
