/**
 * `dh attempt` for a person: one attempt read whole, as words and the
 * response's text, where it was a JSON dump with the body as a numbered
 * map of bytes. `--json` keeps the API's encoding, the body in base64.
 *
 * Everything shown here came from a destination or a sender, so nothing
 * is printed as it came. Text loses the characters a terminal would obey
 * or reorder (`Printable.ts`). The body is decoded as UTF-8 or described
 * by its size, laid out when it is JSON, and cut to `maxBodyLines`. An
 * excerpt is the response's first `maxResponseExcerptBytes`, so a body
 * that long may have been cut inside a character: the bytes of that last
 * character are left off rather than call the whole body binary.
 *
 * What could let someone in is not repeated. A response header named for
 * a credential or a session shows that it was there, not its value; a
 * cookie was never kept. The URL loses its user name, password and query
 * values, and so does a `Location` or `Content-Location` header, where a
 * redirect can carry a token in its query. A signature is described by its secret's last four, as the API
 * gives it. The request's own headers are named and never valued.
 */
import type { AttemptDetail } from "@durablehooks/delivery/application/AttemptDetail";
import {
  type AttemptOutcome,
  maxResponseExcerptBytes,
  type ResponseHeaders,
} from "@durablehooks/delivery/domain/Attempt";
import type {
  AddedHeader,
  SentHeaders,
  Signer,
} from "@durablehooks/delivery/domain/SentHeaders";
import { DateTime } from "effect";
import { printable, printableText } from "./Printable.ts";

/** The most lines of a body shown before the rest is counted. */
export const maxBodyLines = 200;

/** The most characters of one header's value shown. */
export const maxHeaderValue = 200;

/** A shortened value ends with this. */
const more = "…";

const clipped = (text: string, most: number): string =>
  text.length > most ? text.slice(0, most) + more : text;

/**
 * Response headers whose value may let someone in: a credential, a
 * session, a token or a key. Matched on the name, in lower case.
 */
const credential =
  /^(?:authorization|proxy-authorization|cookie|set-cookie)$|token|secret|session|passw|api[-_]?key|credential/;

/**
 * Where an attempt went, without what could let someone in: the user name
 * and password become `***`, as does each query value. Something that is
 * not a URL is shown as it is, made printable.
 */
export const shownUrl = (url: string): string => {
  if (!URL.canParse(url)) {
    return printable(url);
  }
  const parsed = new URL(url);
  const who = parsed.username !== "" || parsed.password !== "" ? "***@" : "";
  const query = [...parsed.searchParams.keys()]
    .map((name) => `${encodeURIComponent(name)}=***`)
    .join("&");
  return printable(
    `${parsed.protocol}//${who}${parsed.host}${parsed.pathname}${query === "" ? "" : `?${query}`}`,
  );
};

/** Response headers whose value is a URL, shown as `shownUrl` shows one. */
const urlHeader = /^(?:content-)?location$/;

/**
 * Stands in for the URL a relative header would be read against, to tell
 * a path from a reference to another host written without a scheme.
 */
const relativeTo = new URL("http://relative.invalid/");

/**
 * A header's URL without what could let someone in. A relative one, as a
 * redirect may give, keeps its path and loses its query values and
 * fragment. One that names a host without a scheme (`//user:pass@host`,
 * or the backslashes and tabs a URL parser reads the same way) is shown
 * as `shownUrl` shows it, and as `//***` when its host cannot be read.
 */
const shownLocation = (value: string): string => {
  if (URL.canParse(value)) {
    return shownUrl(value);
  }
  if (!URL.canParse(value, relativeTo)) {
    return "//***";
  }
  const resolved = new URL(value, relativeTo);
  if (
    resolved.host !== relativeTo.host ||
    resolved.username !== "" ||
    resolved.password !== ""
  ) {
    return shownUrl(resolved.href).slice(relativeTo.protocol.length);
  }
  const [path = "", query] = (value.split("#")[0] ?? "").split(/\?(.*)/s);
  if (query === undefined) {
    return printable(path);
  }
  const names = query
    .split("&")
    .filter((pair) => pair !== "")
    .map((pair) => `${pair.split("=")[0]}=***`)
    .join("&");
  return printable(names === "" ? path : `${path}?${names}`);
};

/**
 * Valid JSON laid out two spaces to a level. It walks the text rather
 * than parse and print it, so a number keeps every digit it was given.
 */
const laidOut = (json: string): string => {
  let out = "";
  let depth = 0;
  let inString = false;
  let escaped = false;
  const newline = () => "\n" + "  ".repeat(depth);
  for (let index = 0; index < json.length; index++) {
    const character = json[index] ?? "";
    if (inString) {
      out += character;
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    switch (character) {
      case '"':
        inString = true;
        out += character;
        break;
      case "{":
      case "[": {
        const rest = json.slice(index + 1).trimStart();
        const close = character === "{" ? "}" : "]";
        if (rest.startsWith(close)) {
          out += character + close;
          index = json.indexOf(close, index + 1);
          break;
        }
        depth++;
        out += character + newline();
        break;
      }
      case "}":
      case "]":
        depth--;
        out += newline() + character;
        break;
      case ",":
        out += "," + newline();
        break;
      case ":":
        out += ": ";
        break;
      case " ":
      case "\t":
      case "\n":
      case "\r":
        break;
      default:
        out += character;
    }
  }
  return out;
};

const isJson = (text: string): boolean => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

/**
 * Whether an excerpt may be the start of a longer body: it is as long as
 * an attempt keeps.
 */
export const mayBeCut = (excerpt: Uint8Array): boolean =>
  excerpt.byteLength >= maxResponseExcerptBytes;

/**
 * A response's excerpt as text: decoded as UTF-8, a character the cut
 * split left off; or `null` when the bytes are not UTF-8.
 */
const decoded = (excerpt: Uint8Array): string | null => {
  try {
    // Streaming keeps an incomplete last character back, not an error.
    return new TextDecoder("utf-8", { fatal: true }).decode(excerpt, {
      stream: mayBeCut(excerpt),
    });
  } catch {
    return null;
  }
};

/**
 * A response's excerpt for a terminal: `(empty)`, its size when it is not
 * text, or its text made printable. With `layOut`, JSON is laid out and
 * the text cut to `maxBodyLines`, saying how many more there were.
 */
export const excerptText = (
  excerpt: Uint8Array,
  options: { readonly layOut: boolean } = { layOut: false },
): string => {
  if (excerpt.byteLength === 0) {
    return "(empty)";
  }
  const text = decoded(excerpt.subarray(0, maxResponseExcerptBytes));
  if (text === null) {
    return `(${excerpt.byteLength} bytes, not text; use --json for base64)`;
  }
  if (!options.layOut) {
    return printableText(text);
  }
  const lines = printableText(isJson(text) ? laidOut(text) : text).split("\n");
  if (lines.length <= maxBodyLines) {
    return lines.join("\n");
  }
  const left = lines.length - maxBodyLines;
  return [
    ...lines.slice(0, maxBodyLines),
    `${more} ${left} more ${left === 1 ? "line" : "lines"}; use --json for the whole excerpt`,
  ].join("\n");
};

const headerLine = (name: string, value: string | null): string => {
  const lower = name.toLowerCase();
  const shown =
    value === null
      ? "(not kept)"
      : credential.test(lower)
        ? "(hidden)"
        : clipped(
            urlHeader.test(lower) ? shownLocation(value) : printable(value),
            maxHeaderValue,
          );
  return `  ${printable(name)}: ${shown}`;
};

const responseHeaderLines = (
  headers: ResponseHeaders | undefined,
): ReadonlyArray<string> => {
  if (headers === undefined) {
    return ["  headers not recorded for this attempt"];
  }
  return [
    ...headers.headers.map((header) => headerLine(header.name, header.value)),
    ...(headers.cut ? ["  (more headers were not kept)"] : []),
  ];
};

const outcomeLines = (outcome: AttemptOutcome): ReadonlyArray<string> => {
  switch (outcome._tag) {
    case "Responded":
      return [
        `response  ${outcome.status}  ${outcome.contentType === null ? "no content type" : printable(outcome.contentType)}`,
        ...responseHeaderLines(outcome.headers),
        "",
        mayBeCut(outcome.bodyExcerpt)
          ? `body  first ${maxResponseExcerptBytes} bytes kept; the response may be longer`
          : "body",
        excerptText(outcome.bodyExcerpt, { layOut: true }),
      ];
    case "Unreachable":
      return [`no response: unreachable (${printable(outcome.reason)})`];
    case "TimedOut":
      return [`no response: timed out after ${outcome.afterMillis}ms`];
  }
};

const secretWords = (
  secrets: ReadonlyArray<{ readonly lastFour: string }>,
  whose: string,
): string => {
  const [current, ...previous] = secrets;
  const one = (lastFour: string | undefined, who: string) =>
    lastFour === undefined || lastFour === ""
      ? `${who} secret`
      : `${who} secret ending ${printable(lastFour)}`;
  return [
    one(current?.lastFour, whose),
    ...previous.map((secret) => `also ${one(secret.lastFour, "the previous")}`),
  ].join(", ");
};

const signerWords = (signer: Signer): string => {
  switch (signer._tag) {
    case "Ours":
      return `signed with ${secretWords(signer.secrets, "your destination's")}`;
    case "Fresh":
      return `${printable(signer.scheme)} signature made with ${secretWords(signer.secrets, "the source's")}`;
    case "Senders":
      return "the sender's own signature, as it came";
  }
};

const addedLine = (header: AddedHeader): string =>
  header._tag === "Shown"
    ? headerLine(header.name, header.value)
    : `  ${printable(header.name)}: ${header.signers.map(signerWords).join("; ")}`;

const sentLines = (sent: SentHeaders | null): ReadonlyArray<string> => {
  if (sent === null) {
    return ["sent", "  not recorded for this attempt"];
  }
  return [
    "sent, beside the request's own headers",
    ...sent.added.map(addedLine),
    sent.forwarded.length === 0
      ? "  no headers forwarded from the request"
      : `  forwarded from the request: ${sent.forwarded.map(printable).join(", ")}`,
  ];
};

/** One attempt in full, for `dh attempt`. */
export const detail = ({ attempt, sent }: AttemptDetail): string =>
  [
    `attempt ${attempt.number} of ${attempt.deliveryId}  ${attempt.id}`,
    `${DateTime.formatIso(attempt.startedAt)}  ${attempt.durationMillis}ms${attempt.url === null ? "" : `  to ${shownUrl(attempt.url)}`}`,
    "",
    ...outcomeLines(attempt.outcome),
    "",
    ...sentLines(sent),
  ].join("\n");
