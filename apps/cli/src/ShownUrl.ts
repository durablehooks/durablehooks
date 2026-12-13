/**
 * A URL as `dh` prints it where the output is likely to be shared: what
 * `dh listen` says on startup and on each delivery's line. Transport
 * errors are reported by category without embedding a URL.
 *
 * A destination's or an API's address can carry a credential: a user and
 * password before the host, or a token in the query or fragment
 * (`?sample=…`, `#access_token=…`). Output is pasted into issues, shown on
 * calls and recorded, so those parts are never printed. What is left, the
 * scheme, host, port and path, is what a person needs to tell where a
 * request went and why it failed; a query or fragment that was there is
 * marked with `?…` so the address does not look like another one. The
 * request itself still goes to the whole URL: only the words change.
 */
import { printable } from "./Printable.ts";

/** What a query or fragment that was there is printed as. */
export const elided = "?…";

/** `url` without its user, password, query or fragment, safe to print. */
export const shown = (url: string): string => {
  if (!URL.canParse(url)) return "[invalid URL]";
  const parsed = new URL(url);
  if (!/^(https?|wss?):$/.test(parsed.protocol)) return "[invalid URL]";
  const hidden = parsed.search !== "" || parsed.hash !== "";
  // `URL` reads a bare origin's path as `/`; it is printed as it was given.
  const path =
    parsed.pathname === "/" &&
    !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*\//.test(url)
      ? ""
      : parsed.pathname;
  const base = `${parsed.protocol}//${parsed.host}${path}`;
  return printable(hidden ? base + elided : base);
};
