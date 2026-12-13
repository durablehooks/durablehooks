/**
 * How requests are shown in a terminal. Kept apart from the commands so the
 * text can be tested without running one.
 *
 * A request's verdict ends its line (`verified`, `held`, `failed
 * (delivered)`), and in `dh tail` says why one failed; a request in full
 * shows its check step by step (`VerdictFormat.ts`). One not checked is
 * shown exactly as before verdicts. A test event (`dh trigger`) is marked
 * `test` after its line; a held one in full says how to check it again.
 * A request that says what it is about has its event type after its
 * content type (`invoice.paid`), and a list asked for fields has each
 * after that, as `path=value`, the value shown as the dashboard's column
 * shows it (`FieldPath.shown`: a string without its quotes). A search's page (`searchLines`) says how
 * far it searched when it stopped before the oldest request, and the
 * `--before` that goes on, even when it found nothing.
 */
import type { CheckOutcome } from "@durablehooks/delivery/domain/CheckOutcome";
import * as FieldPath from "@durablehooks/delivery/domain/FieldPath";
import type {
  ReceivedRequest,
  ReceivedRequestSummary,
} from "@durablehooks/delivery/domain/ReceivedRequest";
import type { Searched } from "@durablehooks/delivery/domain/SearchQuery";
import type { Verification } from "@durablehooks/delivery/domain/Verification";
import { DateTime } from "effect";
import { printable, printableText } from "./Printable.ts";
import * as VerdictFormat from "./VerdictFormat.ts";

/**
 * One line per request: identifier, time, method, path, size, type, its
 * event type when it says one, and its verdict when it was checked.
 */
export const summaryLine = (summary: ReceivedRequestSummary): string =>
  [
    summary.id,
    DateTime.formatIso(summary.receivedAt),
    summary.source?.startsWith("@")
      ? "Outgoing to " + summary.source.slice(1)
      : summary.method.padEnd(7),
    summary.query === "" ? summary.path : `${summary.path}?${summary.query}`,
    `${summary.bodySize}B`,
    summary.contentType ?? "-",
  ].join("  ") +
  eventSuffix(summary) +
  testSuffix(summary) +
  VerdictFormat.listSuffix(summary.verification);

/**
 * A request in a list: its line, then each field the list was asked for,
 * as `path=value`, in the order asked: a string's text, a number or a
 * boolean as it is, `null` for JSON's null, `-` where the body has
 * nothing, and an object or array as compact JSON. `--json` keeps the
 * API's JSON text.
 */
export const listLine = (
  item: ReceivedRequestSummary & {
    readonly fields: Readonly<Record<string, string | null>>;
  },
): string =>
  summaryLine(item) +
  Object.entries(item.fields)
    .map(([path, value]) => `  ${path}=${fieldText(value)}`)
    .join("");

/**
 * A field's value on a line, as `FieldPath.shown` reads it. A string's
 * text is whatever the sender put in the body, read out of its JSON
 * escapes, so its control characters are replaced before it is printed
 * (`Printable.ts`): a newline would forge a row, an escape sequence
 * rewrite the terminal.
 */
const fieldText = (value: string | null): string => {
  const shown = FieldPath.shown(value);
  switch (shown.kind) {
    case "Missing":
      return "-";
    case "Null":
      return "null";
    case "Text":
    case "Json":
      return printable(shown.text);
  }
};

/** What a request that says its event type has after its type. */
const eventSuffix = (summary: { readonly eventType: string | null }): string =>
  summary.eventType === null ? "" : `  ${summary.eventType}`;

/** What a test event's line has after its type: `  test`. */
const testSuffix = (summary: { readonly test: boolean }): string =>
  summary.test ? "  test" : "";

/**
 * A request as `dh tail` shows it arriving: when, `-->`, then what a list
 * shows of it. The arrows read like a conversation, in then out. A failed
 * verdict says why, from the change itself: nothing is read for it.
 */
export const arrivalLine = (summary: ReceivedRequestSummary): string =>
  [
    DateTime.formatIso(summary.receivedAt),
    "-->",
    summary.id,
    summary.method.padEnd(7),
    summary.query === "" ? summary.path : `${summary.path}?${summary.query}`,
    `${summary.bodySize}B`,
    summary.contentType ?? "-",
  ].join("  ") +
  eventSuffix(summary) +
  testSuffix(summary) +
  VerdictFormat.tailSuffix(summary.verification);

/**
 * A held request checked again, as `dh tail` shows it: when, `-->` (it
 * goes in again), the request, and what came of it: verified and given
 * its deliveries, released without passing and why, or still held and
 * why, from the change itself.
 */
export const checkedAgainLine = (event: {
  readonly requestId: string;
  readonly occurredAt: DateTime.Utc;
  readonly outcome: CheckOutcome;
  readonly verification: Pick<
    Verification,
    "status" | "mode" | "scheme" | "check"
  > | null;
  readonly deliveries: number;
}): string =>
  [
    DateTime.formatIso(event.occurredAt),
    "-->",
    event.requestId,
    `checked again: ${VerdictFormat.checkedAgainWords(event)}`,
  ].join("  ");

const decoder = new TextDecoder("utf-8", { fatal: true });

/**
 * The body as text when it is valid UTF-8, and a note of its size otherwise:
 * raw bytes would garble a terminal. Text keeps its lines and tabs, and
 * loses any other character a terminal would obey (`Printable.ts`).
 */
export const bodyText = (body: Uint8Array): string => {
  if (body.byteLength === 0) {
    return "(empty)";
  }
  try {
    return printableText(decoder.decode(body));
  } catch {
    return `(${body.byteLength} bytes, not text; use --json for base64)`;
  }
};

/**
 * A request in full: its line, then its verdict step by step if it was
 * checked, then headers, then body.
 */
export const detail = (request: ReceivedRequest): string =>
  [
    summaryLine(request.summary),
    "",
    ...(request.verification === null
      ? []
      : [
          VerdictFormat.block(request.verification),
          ...(request.held
            ? ["", VerdictFormat.checkAgainHint(request.id)]
            : []),
          "",
        ]),
    ...Object.entries(request.headers)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, value]) => `${name}: ${value}`),
    "",
    bodyText(request.body),
  ].join("\n");

/**
 * A page of a search for a person: a line per match, then, when the
 * search stopped before the oldest request, how many it searched and the
 * `--before` that goes on. `continued` is whether this page went on from
 * an earlier one, so the count is of "more" requests, not the newest.
 */
export const searchLines = <A>(
  page: {
    readonly items: ReadonlyArray<A>;
    readonly next: string | null;
    readonly searched?: Searched | undefined;
  },
  line: (item: A) => string,
  continued: boolean,
): string => {
  const shown = page.items.map(line);
  const rows = page.searched?.rows ?? 0;
  const which = continued
    ? `${rows} more requests`
    : `the newest ${rows} requests`;
  const more =
    page.next === null
      ? []
      : page.items.length === 0
        ? [`No matches in ${which}. More: --before ${page.next}`]
        : ["", `Searched ${which}. More: --before ${page.next}`];
  if (shown.length === 0 && more.length === 0) {
    return "No requests match.";
  }
  return [...shown, ...more].join("\n");
};
