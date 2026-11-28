/**
 * A received request written as the `curl` command that sends it again, for
 * pasting into a terminal.
 */
import * as Json from "./Json.ts";

/** A value inside single quotes in a POSIX shell. */
const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

/**
 * Headers the sender's client or the network added, which `curl` sets for
 * itself or which name a connection that no longer exists.
 */
const dropped = new Set([
  "host",
  "content-length",
  "connection",
  "accept-encoding",
  "traceparent",
  "tracestate",
  "x-forwarded-for",
  "x-forwarded-proto",
  "x-real-ip",
]);

const isDropped = (name: string): boolean =>
  dropped.has(name) || name.startsWith("cf-");

/**
 * The command that posts this request to `url`. A body that is not text
 * cannot be written on a command line, so it is left out and the command
 * says so.
 */
export const command = (
  url: string,
  request: {
    readonly method: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: Uint8Array;
  },
): string => {
  const lines = [`curl -X ${request.method} ${quote(url)}`];
  for (const [name, value] of Object.entries(request.headers).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (!isDropped(name)) {
      lines.push(`  -H ${quote(`${name}: ${value}`)}`);
    }
  }
  if (request.body.byteLength > 0) {
    const text = Json.text(request.body);
    lines.push(
      text === null
        ? `  # the body is ${request.body.byteLength} bytes that are not text`
        : `  --data-raw ${quote(text)}`,
    );
  }
  return lines.join(" \\\n");
};
