/**
 * Where `dh listen` will send a delivery (docs/relay.md, section 3).
 *
 * The URL comes from the environment's routing, which anyone with access to
 * the environment can change. So the machine decides for itself: it sends
 * only to itself (`localhost`, any `127.0.0.0/8` address, `[::1]`) unless it
 * was started with `--allow-host <host>` for another. Otherwise a
 * colleague's `dh apply` could aim a laptop at its own network.
 *
 * A refused delivery is not sent; it is reported as `Unreachable` with
 * `refusal`'s reason, which names the host and the flag. The host is read
 * the way `fetch` will read it (WHATWG URL parsing), so `127.1`, `0x7f.0.0.1`
 * and `[0:0::1]` are what they mean, and nothing can hide an address behind
 * a spelling this rule does not know.
 */
import { Option } from "effect";

/** Whether a URL's hostname, as `URL` normalises it, names this machine. */
export const isThisMachine = (hostname: string): boolean =>
  hostname === "localhost" ||
  hostname === "[::1]" ||
  /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname);

/** A host as `--allow-host` is compared: lower case, without brackets. */
const bare = (host: string): string =>
  host
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, "$1");

/**
 * Why a delivery to `url` is refused, or `None` when it may be sent. An
 * allowed host matches the URL's hostname, or its host with the port.
 */
export const refusal = (
  url: string,
  allowHosts: ReadonlyArray<string>,
): Option.Option<string> => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return Option.some(`dh listen could not read the URL ${url}.`);
  }
  const hostname = parsed.hostname;
  if (isThisMachine(hostname)) {
    return Option.none();
  }
  const allowed = new Set(allowHosts.map(bare));
  if (allowed.has(bare(hostname)) || allowed.has(bare(parsed.host))) {
    return Option.none();
  }
  return Option.some(
    `dh listen sends only to this machine, and ${hostname} is not it. Start dh listen with --allow-host ${bare(hostname)} to send there.`,
  );
};
