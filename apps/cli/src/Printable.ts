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
 *
 * The characters that reorder text (bidi embeddings, overrides, isolates
 * and marks) are replaced too: they make a terminal show text in another
 * order than it reads, so a line can look like something it is not.
 * `printableText` is the same rule for text of several lines, such as a
 * response's body, which keeps its line breaks and tabs.
 */

/** What a control character is printed as. */
export const replacement = "�";

// C0, DEL, C1, and the bidi controls: the Arabic letter mark, the
// left-to-right and right-to-left marks, embeddings and overrides, and
// isolates. Written by code point: the characters themselves do not belong
// in a source file.
const control =
  /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

// The same, except a line feed and a tab.
const controlInText =
  /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/** `label` with every control character replaced. */
export const printable = (label: string): string =>
  label.replace(control, replacement);

/**
 * Text of several lines with every control character replaced except a
 * line feed and a tab. A carriage return before a line feed is dropped,
 * so text written with CRLF reads as it was meant; any other is replaced,
 * since it would print over the line.
 */
export const printableText = (text: string): string =>
  text.replace(/\r\n/g, "\n").replace(controlInText, replacement);
