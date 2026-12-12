/** A local handler's answer, read only when a developer asks for it with
 * `--response` on `dh replay` or `dh trigger --dev`, for that one call.
 *
 * The answer can hold the app's private data, so it is never saved to the
 * history, never part of `--json` or the `dh mcp --dev` tools, and shown
 * only on a terminal. It is read from the same response the attempt already
 * got: no request is sent again. Reading is bounded in bytes and in time
 * after the status arrives, so a handler that streams forever cannot hold
 * the command. What is shown is text with terminal controls replaced, and
 * with every value dh sent in a header and the development key replaced,
 * in case the handler echoes them. Escape sequences show as text. */
import type { IncomingMessage } from "node:http";
import { Schema } from "effect";
import { printable, replacement } from "./Printable.ts";

/** Bytes read from the body at most; anything after is left unread. */
export const maxBytes = 2048;
/** How long to keep reading the body once the status has arrived. */
export const readMs = 2000;
const maxLines = 30;
const redacted = "[redacted]";

export const Answer = Schema.Struct({
  contentType: Schema.NullOr(Schema.String),
  /** Text to show, or null when the body is not text. */
  text: Schema.NullOr(Schema.String),
  /** More of the body was left unread or not shown. */
  truncated: Schema.Boolean,
});
export type Answer = typeof Answer.Type;

export interface Raw {
  readonly contentType: string | null;
  readonly bytes: Uint8Array;
  readonly more: boolean;
}

/** Up to `maxBytes` of the body, stopping `readMs` after the status. */
export const read = (res: IncomingMessage): Promise<Raw> =>
  new Promise((resolve) => {
    const chunks: Array<Buffer> = [];
    let size = 0;
    let more = false;
    const header = res.headers["content-type"];
    const finish = () => {
      clearTimeout(timer);
      res.removeAllListeners("data");
      res.destroy();
      resolve({
        contentType: header === undefined ? null : header.slice(0, 200),
        bytes: Buffer.concat(chunks),
        more,
      });
    };
    const timer = setTimeout(() => {
      more = !res.complete;
      finish();
    }, readMs);
    res.on("data", (chunk: Buffer) => {
      const room = maxBytes - size;
      chunks.push(chunk.subarray(0, room));
      size += Math.min(chunk.length, room);
      if (chunk.length > room) {
        more = true;
        finish();
      }
    });
    res.on("end", finish);
    res.on("error", finish);
  });

const textual = (contentType: string | null) => {
  if (contentType === null) return true;
  const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return (
    type === "" ||
    type.startsWith("text/") ||
    type === "application/json" ||
    type.endsWith("+json") ||
    type === "application/xml" ||
    type.endsWith("+xml") ||
    type === "application/x-www-form-urlencoded"
  );
};

// Beyond Printable's controls: line separators and bidirectional
// overrides, which would reorder what is shown.
const layout = /[\u{2028}\u{2029}\u{202A}-\u{202E}\u{2066}-\u{2069}]/gu;

const variants = (secret: string) => [
  secret,
  JSON.stringify(secret).slice(1, -1),
  encodeURIComponent(secret),
];

/** Remove each secret, and a cut-off start of one at the end, which a
 * byte or line limit can leave. */
const redact = (text: string, secrets: ReadonlyArray<string>) => {
  const all = secrets
    .filter((s) => s.length >= 8)
    .flatMap(variants)
    .sort((a, b) => b.length - a.length);
  let out = text;
  for (const secret of all) out = out.replaceAll(secret, redacted);
  for (const secret of all)
    for (let k = secret.length - 1; k >= 6; k--)
      if (out.endsWith(secret.slice(0, k))) {
        out = out.slice(0, -k) + redacted;
        break;
      }
  return out;
};

/** What to show of a read answer. `secrets` are the values dh sent in
 * headers and the development key. */
export const show = (raw: Raw, secrets: ReadonlyArray<string>): Answer => {
  if (!textual(raw.contentType))
    return { contentType: raw.contentType, text: null, truncated: raw.more };
  // A cut multibyte character at the byte limit becomes U+FFFD.
  const decoded = new TextDecoder("utf-8").decode(raw.bytes);
  const lines = redact(decoded, secrets).replace(/\r\n?/g, "\n").split("\n");
  const kept = lines
    .slice(0, maxLines)
    .map((line) =>
      printable(line.replaceAll("\t", "  ").replace(layout, replacement)),
    );
  return {
    contentType: raw.contentType === null ? null : printable(raw.contentType),
    text: redact(kept.join("\n"), secrets),
    truncated: raw.more || lines.length > maxLines,
  };
};

/** The answer as printed below a result. */
export const describe = (status: number | null, answer: Answer) =>
  [
    "Response " +
      (status ?? "none") +
      (answer.contentType === null ? "" : " · " + answer.contentType) +
      " · not saved" +
      (answer.truncated ? " · first part only" : ""),
    answer.text === null
      ? "Not text, so not shown."
      : answer.text === ""
        ? "Empty body."
        : answer.text,
    "End of response",
  ].join("\n");
