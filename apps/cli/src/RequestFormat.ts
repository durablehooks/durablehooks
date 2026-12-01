/**
 * How requests are shown in a terminal. Kept apart from the commands so the
 * text can be tested without running one.
 *
 * A request's verdict ends its line (`verified`, `held`, `failed
 * (delivered)`), and in `dh tail` says why one failed; a request in full
 * shows its check step by step (`VerdictFormat.ts`). One not checked is
 * shown exactly as before verdicts.
 */
import type {
  ReceivedRequest,
  ReceivedRequestSummary,
} from "@durablehooks/delivery/domain/ReceivedRequest";
import { DateTime } from "effect";
import * as VerdictFormat from "./VerdictFormat.ts";

/**
 * One line per request: identifier, time, method, path, size, type, and
 * its verdict when it was checked.
 */
export const summaryLine = (summary: ReceivedRequestSummary): string =>
  [
    summary.id,
    DateTime.formatIso(summary.receivedAt),
    summary.method.padEnd(7),
    summary.query === "" ? summary.path : `${summary.path}?${summary.query}`,
    `${summary.bodySize}B`,
    summary.contentType ?? "-",
  ].join("  ") + VerdictFormat.listSuffix(summary.verification);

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
  ].join("  ") + VerdictFormat.tailSuffix(summary.verification);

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
      : [VerdictFormat.block(request.verification), ""]),
    ...Object.entries(request.headers)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, value]) => `${name}: ${value}`),
    "",
    bodyText(request.body),
  ].join("\n");
