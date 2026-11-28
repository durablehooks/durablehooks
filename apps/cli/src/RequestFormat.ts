/**
 * How requests are shown in a terminal. Kept apart from the commands so the
 * text can be tested without running one.
 */
import type {
  ReceivedRequest,
  ReceivedRequestSummary,
} from "@durablehooks/delivery/domain/ReceivedRequest";
import { DateTime } from "effect";

/** One line per request: identifier, time, method, path, size, type. */
export const summaryLine = (summary: ReceivedRequestSummary): string =>
  [
    summary.id,
    DateTime.formatIso(summary.receivedAt),
    summary.method.padEnd(7),
    summary.query === "" ? summary.path : `${summary.path}?${summary.query}`,
    `${summary.bodySize}B`,
    summary.contentType ?? "-",
  ].join("  ");

/**
 * A request as `dh tail` shows it arriving: when, `-->`, then what a list
 * shows of it. The arrows read like a conversation, in then out.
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
  ].join("  ");

const decoder = new TextDecoder("utf-8", { fatal: true });

/**
 * The body as text when it is valid UTF-8, and a note of its size otherwise:
 * raw bytes would garble a terminal.
 */
export const bodyText = (body: Uint8Array): string => {
  if (body.byteLength === 0) {
    return "(empty)";
  }
  try {
    return decoder.decode(body);
  } catch {
    return `(${body.byteLength} bytes, not text; use --json for base64)`;
  }
};

/** A request in full: its line, then headers, then body. */
export const detail = (request: ReceivedRequest): string =>
  [
    summaryLine(request.summary),
    "",
    ...Object.entries(request.headers)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, value]) => `${name}: ${value}`),
    "",
    bodyText(request.body),
  ].join("\n");
