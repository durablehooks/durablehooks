/**
 * Which destinations a stack may send to. A hosted stack must not be made to
 * send requests into its own network: to loopback, private, link-local or
 * metadata addresses. A local stack sends to `localhost` on purpose. So the
 * rule is a deployment's policy, read from its configuration, and not part of
 * `DestinationUrl`: that Schema is shared with the CLI, and routing stored
 * before a stack was restricted must keep decoding.
 *
 * Everything about the rule is here and nowhere else. The API checks routing
 * against it when routing is applied, and the sender checks each URL again
 * before anything goes on the wire, so a destination stored before the
 * restriction is refused when it would be sent.
 *
 * Only the URL's host is checked, as the URL parser canonicalises it: the
 * parser already turns `2130706433`, `0x7f.1`, `127.1` and `%31%32%37.0.0.1`
 * into `127.0.0.1`, so nothing here reads decimal, hex or octal itself. What
 * a name resolves to cannot be checked: a Worker cannot resolve a name before
 * `fetch`. So reserved names are refused, and any other name is allowed.
 */
import {
  Config,
  Effect,
  Option,
  Schema,
  SchemaIssue,
  SchemaTransformation,
} from "effect";
import type { RoutingDefinition } from "./RoutingDefinition.ts";

/**
 * A host a restricted stack may send to all the same: every port of it, or
 * only `port`. The host is canonical, as `hostOf` gives it.
 */
export class Exception extends Schema.Class<Exception>(
  "@durablehooks/routing/DestinationPolicy/Exception",
)({
  host: Schema.String,
  port: Schema.optionalKey(Schema.Int),
}) {}

/** Any destination may be sent to: what a local stack does. */
export class AnyDestination extends Schema.TaggedClass<AnyDestination>()(
  "AnyDestination",
  {},
) {}

/** Only public addresses may be sent to, and the hosts excepted. */
export class PublicDestinations extends Schema.TaggedClass<PublicDestinations>()(
  "PublicDestinations",
  { exceptions: Schema.Array(Exception) },
) {}

export const DestinationPolicy = Schema.Union([
  AnyDestination,
  PublicDestinations,
]);
export type DestinationPolicy = typeof DestinationPolicy.Type;

/** The default, and the safe one: public addresses only, no exceptions. */
export const publicOnly = new PublicDestinations({ exceptions: [] });

export const anyDestination = new AnyDestination({});

/** The setting's value that lets a stack send anywhere. */
const anyValue = "all";

/** The port a URL with none in it goes to. */
const defaultPort = (protocol: string): number =>
  protocol === "https:" ? 443 : 80;

/**
 * A URL's host as the rule compares it: lower case and canonical, as the URL
 * parser gives it, without the brackets around an IPv6 address and without
 * the dots a name ends in (`localhost.` is `localhost`). The parser keeps
 * however many were written, so all of them go: `localhost..` must not read
 * as some other name.
 */
const hostOf = (url: URL): string => {
  const { hostname } = url;
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    return hostname.slice(1, -1);
  }
  return hostname.replace(/\.+$/, "");
};

/** Characters that make an entry more than a host and a port. */
const notHostOrPort = /[\s/?#@\\*]/;

/**
 * One entry of the setting, `host` or `host:port`, canonicalised the way a
 * destination's host is: by the URL parser. `None` when it is anything else.
 */
const exceptionOf = (entry: string): Option.Option<Exception> => {
  if (entry === "" || entry.endsWith(":") || notHostOrPort.test(entry)) {
    return Option.none();
  }
  const text = `http://${entry}`;
  if (!URL.canParse(text)) {
    return Option.none();
  }
  const url = new URL(text);
  if (
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    return Option.none();
  }
  const host = hostOf(url);
  if (host === "") {
    return Option.none();
  }
  // The parser drops a port that is the scheme's default, so `host:80`
  // comes back with none. It was written all the same.
  const written = /:\d+$/.test(entry);
  if (url.port !== "") {
    return Option.some(new Exception({ host, port: Number(url.port) }));
  }
  return Option.some(
    written
      ? new Exception({ host, port: defaultPort("http:") })
      : new Exception({ host }),
  );
};

const encodeException = (exception: Exception): string => {
  const host = exception.host.includes(":")
    ? `[${exception.host}]`
    : exception.host;
  return exception.port === undefined ? host : `${host}:${exception.port}`;
};

/**
 * The policy as it is written in a stack's configuration: empty for public
 * addresses only, `all` for any destination, or a comma-separated list of
 * `host` or `host:port` entries excepted from the restriction (an IPv6
 * address in brackets, `[::1]:8080`). An entry that is anything else makes
 * the whole value invalid: a mistyped exception must not open anything, and
 * must not quietly close everything either.
 */
export const DestinationPolicyFromString = Schema.String.pipe(
  Schema.decodeTo(
    DestinationPolicy,
    SchemaTransformation.transformEffect({
      decode: (text, options) => {
        const value = text.trim();
        if (value === "") {
          return Effect.succeed<DestinationPolicy>(publicOnly);
        }
        if (value.toLowerCase() === anyValue) {
          return Effect.succeed<DestinationPolicy>(anyDestination);
        }
        const exceptions: Array<Exception> = [];
        for (const entry of value.split(",")) {
          const exception = exceptionOf(entry.trim());
          if (Option.isNone(exception)) {
            return Effect.fail(
              new SchemaIssue.InvalidValue(
                {
                  message: `"${entry.trim()}" is not a host or host:port. Expected "${anyValue}", or a comma-separated list of host or host:port`,
                },
                text,
                options,
              ),
            );
          }
          exceptions.push(exception.value);
        }
        return Effect.succeed<DestinationPolicy>(
          new PublicDestinations({ exceptions }),
        );
      },
      encode: (policy) =>
        Effect.succeed(
          policy._tag === "AnyDestination"
            ? anyValue
            : policy.exceptions.map(encodeException).join(","),
        ),
    }),
  ),
);

/**
 * The policy a stack's configuration sets under `name`. Unset is public
 * addresses only. A value that does not decode fails the read, so a stack
 * with a mistyped setting fails to start rather than sending anywhere.
 */
export const fromConfig = (name: string): Config.Config<DestinationPolicy> =>
  Config.schema(DestinationPolicyFromString, name).pipe(
    Config.withDefault<DestinationPolicy>(publicOnly),
  );

// IPv4

/** A block of IPv4 addresses that is not global unicast, and what it is. */
interface Block4 {
  readonly first: number;
  readonly bits: number;
  readonly kind: string;
}

const ipv4ToNumber = (address: string): number =>
  address.split(".").reduce((value, part) => value * 256 + Number(part), 0);

const block4 = (address: string, bits: number, kind: string): Block4 => ({
  first: ipv4ToNumber(address),
  bits,
  kind,
});

/** Every IPv4 block that is not global unicast (IANA's special registry). */
const refused4: ReadonlyArray<Block4> = [
  block4("0.0.0.0", 8, "an address of this network"),
  block4("10.0.0.0", 8, "a private address"),
  block4("100.64.0.0", 10, "a carrier-grade NAT address"),
  block4("127.0.0.0", 8, "a loopback address"),
  block4("169.254.0.0", 16, "a link-local address"),
  block4("172.16.0.0", 12, "a private address"),
  block4("192.0.0.0", 24, "an IETF protocol address"),
  block4("192.0.2.0", 24, "a documentation address"),
  block4("192.88.99.0", 24, "a 6to4 relay address"),
  block4("192.168.0.0", 16, "a private address"),
  block4("198.18.0.0", 15, "a benchmarking address"),
  block4("198.51.100.0", 24, "a documentation address"),
  block4("203.0.113.0", 24, "a documentation address"),
  block4("224.0.0.0", 4, "a multicast address"),
  block4("240.0.0.0", 4, "a reserved address"),
];

/** What a dotted-quad IPv4 address is, when it is not public. */
const kindOf4 = (address: string): Option.Option<string> => {
  const value = ipv4ToNumber(address);
  for (const block of refused4) {
    const size = 2 ** (32 - block.bits);
    if (value >= block.first && value < block.first + size) {
      return Option.some(block.kind);
    }
  }
  return Option.none();
};

/** The URL parser prints every IPv4 host it recognised this way. */
const dottedQuad =
  /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

// IPv6

/**
 * The eight 16-bit groups of an IPv6 address, written with or without `::`
 * and with or without a dotted IPv4 address at its end. `None` when it is not
 * one.
 */
const groupsOf6 = (address: string): Option.Option<ReadonlyArray<number>> => {
  let text = address.toLowerCase();
  // A dotted IPv4 address at the end fills the last two groups: write it
  // as those two groups, so what follows reads only hex.
  const lastColon = text.lastIndexOf(":");
  const last = text.slice(lastColon + 1);
  if (last.includes(".")) {
    if (!dottedQuad.test(last)) {
      return Option.none();
    }
    const value = ipv4ToNumber(last);
    const high = Math.floor(value / 65536).toString(16);
    const low = (value % 65536).toString(16);
    text = `${text.slice(0, lastColon + 1)}${high}:${low}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) {
    return Option.none();
  }
  const parse = (half: string): Option.Option<ReadonlyArray<number>> => {
    if (half === "") return Option.some([]);
    const groups: Array<number> = [];
    for (const group of half.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return Option.none();
      groups.push(Number.parseInt(group, 16));
    }
    return Option.some(groups);
  };
  const head = parse(halves[0] ?? "");
  const rest = parse(halves[1] ?? "");
  if (Option.isNone(head) || Option.isNone(rest)) {
    return Option.none();
  }
  const written = head.value.length + rest.value.length;
  if (halves.length === 1) {
    return written === 8 ? Option.some(head.value) : Option.none();
  }
  // `::` stands for one or more groups of zeros.
  if (written > 7) {
    return Option.none();
  }
  const zeros = new Array<number>(8 - written).fill(0);
  return Option.some([...head.value, ...zeros, ...rest.value]);
};

const ipv4Of = (high: number, low: number): string =>
  [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");

/**
 * What an IPv6 address is, when it is not public. Only global unicast,
 * `2000::/3`, is public, less the blocks within it that are not.
 */
const kindOf6 = (groups: ReadonlyArray<number>): Option.Option<string> => {
  const g = (index: number) => groups[index] ?? 0;
  const zeroUpTo = (count: number) =>
    groups.slice(0, count).every((group) => group === 0);
  if ((g(0) & 0xe000) === 0x2000) {
    if (g(0) === 0x2001 && g(1) === 0x0db8) {
      return Option.some("a documentation address");
    }
    if (g(0) === 0x2001 && g(1) < 0x0200) {
      return Option.some("an IETF protocol address");
    }
    if (g(0) === 0x2002) {
      return Option.some("a 6to4 address");
    }
    if (g(0) === 0x3fff && (g(1) & 0xf000) === 0) {
      return Option.some("a documentation address");
    }
    return Option.none();
  }
  if (zeroUpTo(8)) return Option.some("the unspecified address");
  if (zeroUpTo(7) && g(7) === 1) return Option.some("a loopback address");
  if (zeroUpTo(5) && g(5) === 0xffff) {
    return Option.some(`an IPv4-mapped address (${ipv4Of(g(6), g(7))})`);
  }
  if (zeroUpTo(6)) {
    return Option.some(`an IPv4-compatible address (${ipv4Of(g(6), g(7))})`);
  }
  if (g(0) === 0x0064 && g(1) === 0xff9b) {
    return Option.some("a NAT64 address");
  }
  if ((g(0) & 0xfe00) === 0xfc00) return Option.some("a unique local address");
  if ((g(0) & 0xffc0) === 0xfe80) return Option.some("a link-local address");
  if ((g(0) & 0xffc0) === 0xfec0) return Option.some("a site-local address");
  if ((g(0) & 0xff00) === 0xff00) return Option.some("a multicast address");
  return Option.some("a reserved address");
};

// Names

/** What a name is, when it is reserved for a machine or its network. */
const kindOfName = (name: string): Option.Option<string> => {
  if (name === "localhost" || name.endsWith(".localhost")) {
    return Option.some("a name for this machine");
  }
  if (name.endsWith(".local") || name.endsWith(".home.arpa")) {
    return Option.some("a local network name");
  }
  if (name.endsWith(".internal")) {
    return Option.some("an internal name");
  }
  if (!name.includes(".")) {
    return Option.some("a name with no domain");
  }
  // An empty label, `a..b`: no public name has one, and what a resolver
  // makes of it is not ours to guess.
  if (name.startsWith(".") || name.includes("..")) {
    return Option.some("not a name");
  }
  return Option.none();
};

/** What a canonical host is, when it is not public. */
const kindOfHost = (host: string): Option.Option<string> => {
  if (host.includes(":")) {
    return Option.match(groupsOf6(host), {
      onNone: () => Option.some("not an address"),
      onSome: kindOf6,
    });
  }
  if (dottedQuad.test(host)) {
    return kindOf4(host);
  }
  return kindOfName(host);
};

// The rule

/**
 * A destination a stack will not send to, and why, in a few words a person
 * reads after the URL.
 */
export class Refusal extends Schema.Class<Refusal>(
  "@durablehooks/routing/DestinationPolicy/Refusal",
)({
  url: Schema.String,
  reason: Schema.String,
}) {}

/**
 * How a refusal is told to a person, in `dh apply` and in a refused attempt
 * alike, so both say the same about the same URL.
 */
export const describe = (refusal: Refusal): string =>
  `refused to send to ${refusal.url}: ${refusal.reason}`;

const onlyPublic = "and this stack sends only to public addresses";

/** Whether an exception lets this host and port through. */
const excepted = (
  exceptions: ReadonlyArray<Exception>,
  host: string,
  port: number,
): boolean =>
  exceptions.some(
    (exception) =>
      exception.host === host &&
      (exception.port === undefined || exception.port === port),
  );

/**
 * Why a stack with this policy will not send to `url`. `None` when it may.
 * Under `AnyDestination` everything may; otherwise only a URL whose host is
 * public, or excepted with the port it goes to.
 */
export const refusalFor = (
  policy: DestinationPolicy,
  url: string,
): Option.Option<Refusal> => {
  if (policy._tag === "AnyDestination") {
    return Option.none();
  }
  if (!URL.canParse(url)) {
    return Option.some(new Refusal({ url, reason: "it is not a URL" }));
  }
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return Option.some(
      new Refusal({ url, reason: "it is not an http or https URL" }),
    );
  }
  const host = hostOf(parsed);
  const port =
    parsed.port === "" ? defaultPort(parsed.protocol) : Number(parsed.port);
  if (excepted(policy.exceptions, host, port)) {
    return Option.none();
  }
  return Option.map(
    kindOfHost(host),
    (kind) => new Refusal({ url, reason: `${host} is ${kind}, ${onlyPublic}` }),
  );
};

/** A destination in routing that a stack will not send to. */
export class RefusedDestination extends Schema.Class<RefusedDestination>(
  "@durablehooks/routing/DestinationPolicy/RefusedDestination",
)({
  destination: Schema.String,
  url: Schema.String,
  reason: Schema.String,
}) {}

/** Every destination in `routing` that a stack with this policy refuses. */
export const refusalsIn = (
  policy: DestinationPolicy,
  routing: RoutingDefinition,
): ReadonlyArray<RefusedDestination> =>
  Object.entries(routing.destinations).flatMap(([destination, { url }]) =>
    Option.match(refusalFor(policy, url), {
      onNone: () => [],
      onSome: (refusal) => [
        new RefusedDestination({ destination, ...refusal }),
      ],
    }),
  );

/**
 * Routing names a destination this stack will not send to, so it was not
 * applied. The message names each one with its URL and why.
 */
export class DestinationRefused extends Schema.TaggedError<DestinationRefused>()(
  "DestinationRefused",
  {
    message: Schema.String,
    refusals: Schema.Array(RefusedDestination),
  },
) {}

/**
 * Succeeds when every destination in `routing` may be sent to, and fails
 * with `DestinationRefused`, naming each that may not, otherwise.
 */
export const admit = Effect.fn("DestinationPolicy.admit")(function* (
  policy: DestinationPolicy,
  routing: RoutingDefinition,
) {
  const refusals = refusalsIn(policy, routing);
  if (refusals.length === 0) {
    return;
  }
  const lines = refusals.map(
    (refused) => `  ${refused.destination}: ${describe(refused)}`,
  );
  return yield* new DestinationRefused({
    message: [
      "The routing was not applied. A destination it names is refused:",
      ...lines,
    ].join("\n"),
    refusals,
  });
});
