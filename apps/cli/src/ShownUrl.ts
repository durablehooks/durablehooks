/**
 * A URL as `dh` prints it where the output is likely to be shared: what
 * `dh listen` says on startup, on each delivery's line, in an outcome's
 * reason (stdout, `--json` and what is reported to the environment) and
 * in its errors.
 *
 * A destination's or an API's address can carry a credential: a user and
 * password before the host, or a token in the query or fragment
 * (`?sample=…`, `#access_token=…`). Output is pasted into issues, shown on
 * calls and recorded, so those parts are never printed. What is left, the
 * scheme, host, port and path, is what a person needs to tell where a
 * request went and why it failed; a query or fragment that was there is
 * marked with `?…` so the address does not look like another one. The
 * request itself still goes to the whole URL: only the words change.
 *
 * `scrubbed` does the same to every URL inside a message, since an HTTP
 * client's error names the request it made (`Transport error (POST
 * http://…?token=…)`) and a socket's names the address it opened.
 */
import { printable } from "./Printable.ts";

/** What a query or fragment that was there is printed as. */
export const elided = "?…";

// A URL inside running text: a scheme, `://`, then anything up to a space,
// a quote or a bracket that closes it. Square brackets stay in, for an
// IPv6 host.
const inText = /[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s"'<>(){}`]+/g;

// Punctuation that ends a sentence rather than the URL.
const trailing = /[.,;:!?]+$/;

/**
 * A URL that `URL` cannot read is cut where a query or fragment would
 * start, and a user's part before `@` is dropped, so even a malformed
 * address prints nothing that follows them.
 */
const roughly = (url: string): string => {
  const cut = url.search(/[?#]/);
  const head = cut === -1 ? url : url.slice(0, cut);
  const bare = head.replace(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/]*@/, "$1");
  return cut === -1 ? bare : bare + elided;
};

/** `url` without its user, password, query or fragment, safe to print. */
export const shown = (url: string): string => {
  if (!URL.canParse(url)) return printable(roughly(url));
  const parsed = new URL(url);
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

/** `text` with every URL in it `shown`. */
export const scrubbed = (text: string): string =>
  text.replace(inText, (found) => {
    const end = trailing.exec(found)?.[0] ?? "";
    const url = end === "" ? found : found.slice(0, -end.length);
    return shown(url) + end;
  });
