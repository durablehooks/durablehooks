/**
 * Which destination URLs the cloud may send to: on the hosted service, only
 * public addresses on the internet. Anyone who can apply routing chooses a
 * destination's URL, and the dispatcher sends from inside Cloudflare, so a
 * URL naming `localhost`, a private network or the metadata address would
 * aim the service at what is behind it.
 *
 * The URL is read exactly as `fetch` will read it (WHATWG `URL`), which
 * writes every spelling of an IPv4 address (`2130706433`, `0177.0.0.1`,
 * `0x7f.1`, `127.1`) as a dotted quad, lower-cases a name, and writes an
 * IPv6 address compressed in hex (`[::ffff:127.0.0.1]` is
 * `[::ffff:7f00:1]`). So the rule reads only the normalised `hostname`, and
 * no spelling it does not know can hide an address from it. A user name
 * before an `@` is not the host, and is refused on its own account.
 *
 * It refuses by default where that is cheap: of IPv6 only global unicast
 * (2000::/3) is allowed, less its special ranges, and a name with no dot
 * or under a top-level domain kept for private use is refused. Ports are
 * not limited, and http is allowed as https is: the rule is about where,
 * not how.
 *
 * A destination `via: "listen"` is never checked: its URL is an address on
 * a developer's machine on purpose, and that machine decides for itself
 * where it sends (apps/cli/src/SendTo.ts). Each refusal of an address that
 * could be the person's own says how to reach it that way.
 */
import { Config, Option, Schema } from "effect";
import { InvalidDestination } from "../application/InvalidDestination.ts";
import type { RoutingDefinition } from "./RoutingDefinition.ts";

/**
 * What a deployment lets the cloud send to. `public`: only public
 * addresses on the internet, on every deployed stage. `any`: anything, for
 * a local stack and the tests, whose receivers are on `localhost`.
 */
export const Reach = Schema.Literals(["public", "any"]);
export type Reach = typeof Reach.Type;

/** The variable a deployment's reach is set by. */
export const setting = "DURABLEHOOKS_DESTINATIONS";

/**
 * The deployment's reach, `public` unless the variable says `any`, so a
 * deployment (one run by someone else included) is held to public
 * addresses unless told otherwise. Anything else in it fails the read, and
 * so the Worker that reads it, rather than reading as either.
 *
 * Kept here, beside the rule, so the API Worker (at apply), the dispatcher
 * (at send) and the stack (which refuses `any` on a deployed stage) read
 * one name with one default. A Worker reads it in its outer Effect, where
 * Alchemy binds what is read to the deployed Worker.
 */
export const reach: Config.Config<Reach> = Config.schema(Reach, setting).pipe(
  Config.withDefault("public"),
);

/**
 * Why a URL is refused:
 *
 * - `unreadable`: not a URL `fetch` could read.
 * - `scheme`: neither http nor https.
 * - `credentials`: it carries a user name or password.
 * - `this-machine`: the machine that sends it (`localhost`, loopback).
 * - `private`: an address not on the internet (a private network,
 *   link-local, documentation, multicast, reserved).
 * - `not-public-name`: a name the public internet does not have.
 */
export const RefusalKind = Schema.Literals([
  "unreadable",
  "scheme",
  "credentials",
  "this-machine",
  "private",
  "not-public-name",
]);
export type RefusalKind = typeof RefusalKind.Type;

/**
 * A refusal, said without where, so a caller can put
 * `destinations.<name>.url: ` before it.
 */
export const Refusal = Schema.Struct({
  kind: RefusalKind,
  message: Schema.String,
});
export type Refusal = typeof Refusal.Type;

const refused = (kind: RefusalKind, message: string): Option.Option<Refusal> =>
  Option.some({ kind, message });

const viaListen =
  'To deliver to an app on your own machine, give the destination via: "listen" and run dh listen.';

const onYourNetwork = (host: string): string =>
  `To deliver to a machine on your own network, give the destination via: "listen" and run dh listen --allow-host ${host} on a machine that can reach it.`;

/** `shown` is on the machine that sends it. */
const thisMachine = (shown: string): Option.Option<Refusal> =>
  refused(
    "this-machine",
    `${shown} is an address on the machine that sends to it: from the cloud, that is the cloud itself, never your machine. ${viaListen}`,
  );

/** A range of addresses the cloud does not send to, and what it is. */
interface Range {
  readonly cidr: string;
  readonly name: string;
  /** Whether a person's own network could use it, so `dh listen` reaches it. */
  readonly network: boolean;
}

// IPv4

interface Range4 extends Range {
  readonly base: number;
  readonly bits: number;
}

/** A range written as it is named. One that does not read is a typo here. */
const range4 = (cidr: string, name: string, network: boolean): Range4 => {
  const [base = "", bits] = cidr.split("/");
  const address = dottedQuad(base);
  if (address === undefined) {
    throw new Error(`not an IPv4 range: ${cidr}`);
  }
  return { cidr, name, network, base: address, bits: Number(bits) };
};

/** A dotted quad as a number, or `undefined` when it is not one. */
const dottedQuad = (text: string): number | undefined => {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (match === null) {
    return undefined;
  }
  const octets = match.slice(1).map(Number);
  if (octets.some((octet) => octet > 255)) {
    return undefined;
  }
  return octets.reduce((sum, octet) => sum * 256 + octet, 0);
};

const quadOf = (address: number): string =>
  [24, 16, 8, 0].map((shift) => (address >>> shift) & 255).join(".");

const in4 = (address: number, range: Range4): boolean => {
  const mask = range.bits === 0 ? 0 : (0xffffffff << (32 - range.bits)) >>> 0;
  return (address & mask) >>> 0 === (range.base & mask) >>> 0;
};

const thisMachine4 = [
  range4("0.0.0.0/8", "this network", false),
  range4("127.0.0.0/8", "loopback", false),
];

const notPublic4 = [
  range4("10.0.0.0/8", "a private network", true),
  range4("100.64.0.0/10", "shared address space, for carrier-grade NAT", true),
  range4("169.254.0.0/16", "link-local", true),
  range4("172.16.0.0/12", "a private network", true),
  range4("192.0.0.0/24", "kept for protocol assignments", false),
  range4("192.0.2.0/24", "kept for documentation", false),
  range4("192.88.99.0/24", "the retired 6to4 relay", false),
  range4("192.168.0.0/16", "a private network", true),
  range4("198.18.0.0/15", "kept for benchmarking", false),
  range4("198.51.100.0/24", "kept for documentation", false),
  range4("203.0.113.0/24", "kept for documentation", false),
  range4("224.0.0.0/4", "multicast", false),
  range4("240.0.0.0/4", "reserved, the broadcast address among them", false),
];

const metadata = dottedQuad("169.254.169.254");

/** A range refused, said of `shown`, with `host` for `--allow-host`. */
const inRange = (
  shown: string,
  range: Range,
  host: string,
): Option.Option<Refusal> =>
  refused(
    "private",
    range.network
      ? `${shown} is in ${range.cidr} (${range.name}), which the cloud does not send to. ${onYourNetwork(host)}`
      : `${shown} is in ${range.cidr} (${range.name}), not an address on the internet, so the cloud does not send to it.`,
  );

/** Why the cloud does not send to this IPv4 address, if it does not. */
const refusal4 = (
  address: number,
  shown: string,
  host: string,
): Option.Option<Refusal> => {
  if (thisMachine4.some((range) => in4(address, range))) {
    return thisMachine(shown);
  }
  if (address === metadata) {
    return refused(
      "private",
      `${shown} is the metadata address, where a cloud machine reads its own credentials, so the cloud does not send to it.`,
    );
  }
  const range = notPublic4.find((candidate) => in4(address, candidate));
  return range === undefined ? Option.none() : inRange(shown, range, host);
};

// IPv6

type Groups = ReadonlyArray<number>;

/** An IPv6 address without brackets as its eight groups, or `undefined`. */
const groupsOf = (text: string): Groups | undefined => {
  const halves = text.split("::");
  if (halves.length > 2) {
    return undefined;
  }
  const side = (part: string | undefined): Array<number> | undefined => {
    if (part === undefined || part === "") {
      return [];
    }
    const groups: Array<number> = [];
    const pieces = part.split(":");
    for (const [index, piece] of pieces.entries()) {
      // WHATWG writes a dotted tail in hex, but read one all the same.
      if (index === pieces.length - 1 && piece.includes(".")) {
        const address = dottedQuad(piece);
        if (address === undefined) {
          return undefined;
        }
        groups.push(address >>> 16, address & 0xffff);
      } else if (/^[0-9a-f]{1,4}$/i.test(piece)) {
        groups.push(Number.parseInt(piece, 16));
      } else {
        return undefined;
      }
    }
    return groups;
  };
  const left = side(halves[0]);
  const right = side(halves[1]);
  if (left === undefined || right === undefined) {
    return undefined;
  }
  if (halves.length === 1) {
    return left.length === 8 ? left : undefined;
  }
  const missing = 8 - left.length - right.length;
  return missing < 1
    ? undefined
    : [...left, ...Array.from({ length: missing }, () => 0), ...right];
};

interface Range6 extends Range {
  readonly base: Groups;
  readonly bits: number;
}

/** A range written as it is named. One that does not read is a typo here. */
const range6 = (cidr: string, name: string, network: boolean): Range6 => {
  const [base = "", bits] = cidr.split("/");
  const groups = groupsOf(base);
  if (groups === undefined) {
    throw new Error(`not an IPv6 range: ${cidr}`);
  }
  return { cidr, name, network, base: groups, bits: Number(bits) };
};

const in6 = (address: Groups, range: Range6): boolean =>
  address.every((group, index) => {
    const take = Math.min(16, Math.max(0, range.bits - 16 * index));
    const mask = (0xffff << (16 - take)) & 0xffff;
    return (group & mask) === ((range.base[index] ?? 0) & mask);
  });

/** Ranges whose last 32 bits are an IPv4 address. */
const embedding4 = [
  range6("::ffff:0:0/96", "IPv4-mapped", false),
  range6("::/96", "IPv4-compatible", false),
  range6("64:ff9b::/96", "NAT64", false),
  range6("64:ff9b:1::/48", "local NAT64", false),
];

const globalUnicast = range6("2000::/3", "global unicast", false);

/** Inside 2000::/3, what is still not on the internet. */
const special6 = [
  range6("2001:db8::/32", "kept for documentation", false),
  range6("2001::/23", "kept for protocols, Teredo among them", false),
  range6("2002::/16", "6to4", false),
  range6("3fff::/20", "kept for documentation", false),
];

/** Outside 2000::/3, named where a person may meet one. */
const outside6 = [
  range6("fc00::/7", "unique local, a private network", true),
  range6("fe80::/10", "link-local", true),
  range6("fec0::/10", "site-local, retired", true),
  range6("ff00::/8", "multicast", false),
  range6("100::/64", "kept for discarding", false),
];

/** Why the cloud does not send to this IPv6 address, if it does not. */
const refusal6 = (
  address: Groups,
  shown: string,
  host: string,
): Option.Option<Refusal> => {
  // `::` and `::1`, before the IPv4-compatible range they are in.
  if (address.slice(0, 7).every((group) => group === 0)) {
    const last = address[7] ?? 0;
    if (last === 0 || last === 1) {
      return thisMachine(shown);
    }
  }
  const embedding = embedding4.find((range) => in6(address, range));
  if (embedding !== undefined) {
    const v4 = (((address[6] ?? 0) << 16) | (address[7] ?? 0)) >>> 0;
    const as = `${shown} (${quadOf(v4)}, written as IPv6)`;
    return Option.orElse(refusal4(v4, as, host), () =>
      refused(
        "private",
        `${shown} is ${quadOf(v4)} written as an IPv6 address (${embedding.cidr}, ${embedding.name}), which the cloud does not send to. Give the IPv4 address instead.`,
      ),
    );
  }
  if (!in6(address, globalUnicast)) {
    const range = outside6.find((candidate) => in6(address, candidate));
    return range === undefined
      ? refused(
          "private",
          `${shown} is not a global unicast address (2000::/3), the only IPv6 addresses on the internet, so the cloud does not send to it.`,
        )
      : inRange(shown, range, host);
  }
  const range = special6.find((candidate) => in6(address, candidate));
  return range === undefined ? Option.none() : inRange(shown, range, host);
};

// Names

/** Top-level domains kept for private or special use, never public. */
const privateTopLevel = new Set([
  "local",
  "internal",
  "localdomain",
  "lan",
  "home",
  "corp",
  "intranet",
  "private",
  "test",
  "invalid",
  "example",
  "onion",
  "alt",
]);

const notPublicName = (
  shown: string,
  why: string,
  host: string,
): Option.Option<Refusal> =>
  refused(
    "not-public-name",
    `${shown} is not a name on the public internet (${why}), so the cloud cannot reach it. ${onYourNetwork(host)}`,
  );

/**
 * A label WHATWG would read as a number, which ends a name it reads as an
 * IPv4 address: digits, or `0x` and hex digits.
 */
const numeric = (label: string): boolean => /^(\d+|0x[0-9a-f]*)$/i.test(label);

/**
 * A URL with a user name or password. Asked only once the address is
 * allowed, so `https://example.com@127.0.0.1/` is refused for where it
 * goes, which is what a person needs to hear.
 */
const credentialsOf = (parsed: URL): Option.Option<Refusal> =>
  parsed.username === "" && parsed.password === ""
    ? Option.none()
    : refused(
        "credentials",
        `A destination's URL cannot carry a user name or password (${parsed.origin}). Put a token your app checks in its path or query instead.`,
      );

/**
 * Why the cloud would not send to `url`, or `None` when it may. Read as
 * `fetch` reads it; the message names the URL's origin, never its path or
 * query.
 */
export const refusal = (url: string): Option.Option<Refusal> => {
  if (!URL.canParse(url)) {
    return refused(
      "unreadable",
      `${JSON.stringify(url)} is not a URL that can be read. Give an http or https address, such as https://example.com/webhooks.`,
    );
  }
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return refused(
      "scheme",
      `A destination is sent over http or https, not ${parsed.protocol.slice(0, -1)}.`,
    );
  }
  const shown = parsed.origin;
  const hostname = parsed.hostname;

  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    const bare = hostname.slice(1, -1);
    const groups = groupsOf(bare);
    if (groups === undefined) {
      return refused(
        "unreadable",
        `${shown} is not an IPv6 address that can be read.`,
      );
    }
    return Option.orElse(refusal6(groups, shown, bare), () =>
      credentialsOf(parsed),
    );
  }

  // `localhost.` is `localhost`, and `127.1..` is a name WHATWG leaves
  // alone that a resolver may read as `127.0.0.1`: without the dots, read
  // it again as `fetch` would.
  let name = hostname.replace(/\.+$/, "");
  if (name !== hostname && name !== "") {
    if (!URL.canParse(`http://${name}/`)) {
      return refused(
        "unreadable",
        `${shown} is not an address that can be read.`,
      );
    }
    name = new URL(`http://${name}/`).hostname;
  }

  const address = dottedQuad(name);
  if (address !== undefined) {
    return Option.orElse(refusal4(address, shown, hostname), () =>
      credentialsOf(parsed),
    );
  }
  const labels = name.split(".");
  const last = labels[labels.length - 1] ?? "";
  if (numeric(last)) {
    return refused(
      "unreadable",
      `${shown} is not an address that can be read.`,
    );
  }
  if (name === "localhost" || name.endsWith(".localhost")) {
    return thisMachine(shown);
  }
  if (labels.length < 2) {
    return notPublicName(shown, "it has no dot", hostname);
  }
  if (name === "home.arpa" || name.endsWith(".home.arpa")) {
    return notPublicName(
      shown,
      "names under .home.arpa are a home network's",
      hostname,
    );
  }
  if (privateTopLevel.has(last)) {
    return notPublicName(shown, `names under .${last} never are`, hostname);
  }
  return credentialsOf(parsed);
};

/**
 * The first destination, in routing's order, that the cloud would send to
 * and whose URL it refuses, or `None` when there is none. A destination
 * `via: "listen"` is never checked: its URL is an address on the
 * developer's machine on purpose.
 */
export const refusedDestination = (
  definition: RoutingDefinition,
): Option.Option<InvalidDestination> => {
  for (const [name, destination] of Object.entries(definition.destinations)) {
    if (destination.via === "listen") {
      continue;
    }
    const found = refusal(destination.url);
    if (Option.isSome(found)) {
      return Option.some(
        new InvalidDestination({
          destination: name,
          field: "url",
          message: found.value.message,
        }),
      );
    }
  }
  return Option.none();
};
