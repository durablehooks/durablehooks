/**
 * The destination policy: which URLs a restricted stack refuses, how the
 * setting that chooses the policy reads, and what is said about a refusal.
 * Each URL is written as a person would type it into a config file, since
 * that is what the rule is given.
 */
import { describe, expect, test } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { ConfigProvider, Effect, Exit, Option, Schema } from "effect";
import {
  admit,
  AnyDestination,
  anyDestination,
  DestinationPolicyFromString,
  describe as describeRefusal,
  type DestinationPolicy,
  Exception,
  fromConfig,
  PublicDestinations,
  publicOnly,
  refusalFor,
  refusalsIn,
} from "../src/domain/DestinationPolicy.ts";
import { RoutingDefinition } from "../src/domain/RoutingDefinition.ts";

const reasonFor = (url: string, policy: DestinationPolicy = publicOnly) =>
  Option.getOrUndefined(
    Option.map(refusalFor(policy, url), (refusal) => refusal.reason),
  );

const refused = (url: string, policy: DestinationPolicy = publicOnly) =>
  Option.isSome(refusalFor(policy, url));

describe("refusalFor, IPv4", () => {
  // Each block that is not global unicast, at its first and last address.
  const blocks: ReadonlyArray<readonly [string, string, string]> = [
    ["0.0.0.0", "0.255.255.255", "an address of this network"],
    ["10.0.0.0", "10.255.255.255", "a private address"],
    ["100.64.0.0", "100.127.255.255", "a carrier-grade NAT address"],
    ["127.0.0.0", "127.255.255.255", "a loopback address"],
    ["169.254.0.0", "169.254.255.255", "a link-local address"],
    ["172.16.0.0", "172.31.255.255", "a private address"],
    ["192.0.0.0", "192.0.0.255", "an IETF protocol address"],
    ["192.0.2.0", "192.0.2.255", "a documentation address"],
    ["192.88.99.0", "192.88.99.255", "a 6to4 relay address"],
    ["192.168.0.0", "192.168.255.255", "a private address"],
    ["198.18.0.0", "198.19.255.255", "a benchmarking address"],
    ["198.51.100.0", "198.51.100.255", "a documentation address"],
    ["203.0.113.0", "203.0.113.255", "a documentation address"],
    ["224.0.0.0", "239.255.255.255", "a multicast address"],
    ["240.0.0.0", "255.255.255.255", "a reserved address"],
  ];

  for (const [first, last, kind] of blocks) {
    test(`refuses ${first} to ${last}: ${kind}`, () => {
      for (const address of [first, last]) {
        expect(reasonFor(`http://${address}/hooks`)).toBe(
          `${address} is ${kind}, and this stack sends only to public addresses`,
        );
      }
    });
  }

  test("allows the public addresses either side of a block", () => {
    for (const address of [
      "1.0.0.0",
      "9.255.255.255",
      "11.0.0.0",
      "100.63.255.255",
      "100.128.0.0",
      "126.255.255.255",
      "128.0.0.0",
      "169.253.255.255",
      "169.255.0.0",
      "172.15.255.255",
      "172.32.0.0",
      "192.167.255.255",
      "192.169.0.0",
      "198.17.255.255",
      "198.20.0.0",
      "223.255.255.255",
    ]) {
      expect(refused(`http://${address}/`)).toBe(false);
    }
  });

  test("the metadata address is link-local", () => {
    expect(reasonFor("http://169.254.169.254/latest/meta-data/")).toBe(
      "169.254.169.254 is a link-local address, and this stack sends only to public addresses",
    );
  });

  test("refuses every spelling of loopback the URL parser understands", () => {
    for (const url of [
      "http://2130706433/",
      "http://0x7f.1/",
      "http://017700000001/",
      "http://127.1/",
      "http://127.0.0.1./",
      "http://%31%32%37.0.0.1/",
      "http://１２７.０.０.１/",
    ]) {
      expect(reasonFor(url)).toBe(
        "127.0.0.1 is a loopback address, and this stack sends only to public addresses",
      );
    }
    expect(reasonFor("http://0/")).toBe(
      "0.0.0.0 is an address of this network, and this stack sends only to public addresses",
    );
  });

  test("checks the host, not the userinfo", () => {
    expect(refused("http://user@127.0.0.1/")).toBe(true);
    expect(refused("http://user:secret@10.0.0.1:8080/")).toBe(true);
    expect(refused("http://127.0.0.1@example.com/")).toBe(false);
  });
});

describe("refusalFor, IPv6", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["http://[::1]/", "::1 is a loopback address"],
    ["http://[0:0:0:0:0:0:0:1]/", "::1 is a loopback address"],
    ["http://[::]/", ":: is the unspecified address"],
    [
      "http://[::ffff:127.0.0.1]/",
      "::ffff:7f00:1 is an IPv4-mapped address (127.0.0.1)",
    ],
    [
      "http://[::ffff:7f00:1]/",
      "::ffff:7f00:1 is an IPv4-mapped address (127.0.0.1)",
    ],
    [
      "http://[::ffff:8.8.8.8]/",
      "::ffff:808:808 is an IPv4-mapped address (8.8.8.8)",
    ],
    [
      "http://[::ffff:169.254.169.254]/",
      "::ffff:a9fe:a9fe is an IPv4-mapped address (169.254.169.254)",
    ],
    [
      "http://[::10.0.0.1]/",
      "::a00:1 is an IPv4-compatible address (10.0.0.1)",
    ],
    ["http://[64:ff9b::1.2.3.4]/", "64:ff9b::102:304 is a NAT64 address"],
    ["http://[64:ff9b:1::1]/", "64:ff9b:1::1 is a NAT64 address"],
    ["http://[100::1]/", "100::1 is a reserved address"],
    ["http://[fc00::1]/", "fc00::1 is a unique local address"],
    ["http://[fd00:ec2::254]/", "fd00:ec2::254 is a unique local address"],
    ["http://[fe80::1]/", "fe80::1 is a link-local address"],
    ["http://[febf:ffff::1]/", "febf:ffff::1 is a link-local address"],
    ["http://[fec0::1]/", "fec0::1 is a site-local address"],
    ["http://[ff02::1]/", "ff02::1 is a multicast address"],
    ["http://[2001::1]/", "2001::1 is an IETF protocol address"],
    ["http://[2001:1ff::1]/", "2001:1ff::1 is an IETF protocol address"],
    ["http://[2001:db8::1]/", "2001:db8::1 is a documentation address"],
    ["http://[3fff::1]/", "3fff::1 is a documentation address"],
    ["http://[3fff:fff::1]/", "3fff:fff::1 is a documentation address"],
    ["http://[2002:7f00:1::]/", "2002:7f00:1:: is a 6to4 address"],
    ["http://[1fff:ffff::1]/", "1fff:ffff::1 is a reserved address"],
    ["http://[4000::1]/", "4000::1 is a reserved address"],
  ];

  for (const [url, reason] of cases) {
    test(`refuses ${url}`, () => {
      expect(reasonFor(url)).toBe(
        `${reason}, and this stack sends only to public addresses`,
      );
    });
  }

  test("allows global unicast", () => {
    for (const url of [
      "http://[2606:4700:4700::1111]/",
      "https://[2001:4860:4860::8888]:8443/hooks",
      "http://[2001:200::1]/",
      "http://[3fff:1000::1]/",
      "http://[2000::]/",
      "http://[3ffe:ffff::1]/",
    ]) {
      expect(refused(url)).toBe(false);
    }
  });
});

describe("refusalFor, names", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["http://localhost:3000/hooks", "localhost is a name for this machine"],
    ["http://LOCALHOST./", "localhost is a name for this machine"],
    ["http://app.localhost/", "app.localhost is a name for this machine"],
    ["http://Printer.Local/", "printer.local is a local network name"],
    ["http://router.home.arpa./", "router.home.arpa is a local network name"],
    [
      "http://metadata.google.internal/",
      "metadata.google.internal is an internal name",
    ],
    ["http://metadata/", "metadata is a name with no domain"],
    ["http://Intranet./", "intranet is a name with no domain"],
    // The parser keeps every trailing dot that was written.
    ["http://localhost../", "localhost is a name for this machine"],
    ["http://app.localhost.../", "app.localhost is a name for this machine"],
    ["http://example..com/", "example..com is not a name"],
  ];

  for (const [url, reason] of cases) {
    test(`refuses ${url}`, () => {
      expect(reasonFor(url)).toBe(
        `${reason}, and this stack sends only to public addresses`,
      );
    });
  }

  test("allows public names and addresses", () => {
    for (const url of [
      "https://example.com/hooks",
      "http://1.1.1.1/",
      "http://8.8.8.8:8080/x",
      "https://localhost.example.com/",
      "https://internal.example.com/",
      "https://example.com./hooks",
    ]) {
      expect(refused(url)).toBe(false);
    }
  });

  test("refuses what is not an http or https URL", () => {
    expect(reasonFor("not a url")).toBe("it is not a URL");
    expect(reasonFor("ftp://example.com/")).toBe(
      "it is not an http or https URL",
    );
  });
});

describe("refusalFor, exceptions and anyDestination", () => {
  const policy = (...exceptions: Array<Exception>) =>
    new PublicDestinations({ exceptions });

  test("anyDestination refuses nothing", () => {
    for (const url of [
      "http://localhost:3000/",
      "http://169.254.169.254/",
      "http://[::1]/",
      "not a url",
    ]) {
      expect(refused(url, anyDestination)).toBe(false);
    }
  });

  test("a host on its own covers every port of it", () => {
    const local = policy(new Exception({ host: "localhost" }));
    expect(refused("http://localhost/", local)).toBe(false);
    expect(refused("http://localhost:4712/hooks", local)).toBe(false);
    expect(refused("https://LOCALHOST.:1/", local)).toBe(false);
  });

  test("a host and port covers that port only", () => {
    const acme = policy(new Exception({ host: "localhost", port: 4712 }));
    expect(refused("http://localhost:4712/hooks", acme)).toBe(false);
    expect(refused("http://localhost:4713/hooks", acme)).toBe(true);
    expect(refused("http://localhost/hooks", acme)).toBe(true);
  });

  test("a URL without a port goes to its scheme's default", () => {
    const web = policy(new Exception({ host: "10.0.0.1", port: 80 }));
    expect(refused("http://10.0.0.1/", web)).toBe(false);
    expect(refused("http://10.0.0.1:80/", web)).toBe(false);
    expect(refused("https://10.0.0.1/", web)).toBe(true);
    const tls = policy(new Exception({ host: "10.0.0.1", port: 443 }));
    expect(refused("https://10.0.0.1/", tls)).toBe(false);
  });

  test("an exception is for the host it names, not what it resolves to", () => {
    const local = policy(new Exception({ host: "localhost" }));
    expect(refused("http://127.0.0.1/", local)).toBe(true);
    expect(refused("http://[::1]/", local)).toBe(true);
  });

  test("an exception for an address covers every spelling of it", () => {
    const loopback = policy(new Exception({ host: "127.0.0.1" }));
    expect(refused("http://2130706433/", loopback)).toBe(false);
    expect(refused("http://127.1:8080/", loopback)).toBe(false);
    const v6 = policy(new Exception({ host: "::1", port: 8080 }));
    expect(refused("http://[0:0::1]:8080/", v6)).toBe(false);
  });
});

describe("DestinationPolicyFromString", () => {
  const decode = Schema.decodeUnknownSync(DestinationPolicyFromString);

  test("empty or blank is public addresses only", () => {
    for (const value of ["", "   ", "\t"]) {
      expect(decode(value)).toEqual(publicOnly);
    }
  });

  test("all is any destination", () => {
    expect(decode("all")).toBeInstanceOf(AnyDestination);
    expect(decode(" all ")).toBeInstanceOf(AnyDestination);
  });

  test("a list is the hosts excepted, canonicalised", () => {
    expect(
      decode("LOCALHOST:8080, 127.1,[::1]:9000,example.internal:80,Router."),
    ).toEqual(
      new PublicDestinations({
        exceptions: [
          new Exception({ host: "localhost", port: 8080 }),
          new Exception({ host: "127.0.0.1" }),
          new Exception({ host: "::1", port: 9000 }),
          new Exception({ host: "example.internal", port: 80 }),
          new Exception({ host: "router" }),
        ],
      }),
    );
  });

  test("an entry that is not a host or host:port makes the value invalid", () => {
    for (const value of [
      "http://localhost:3000",
      "localhost/hooks",
      "*.internal",
      "localhost,,10.0.0.1",
      "localhost,",
      "localhost:",
      "user@localhost",
      "localhost:99999",
      "localhost:port",
      "::1",
      "[::1",
      "local host",
    ]) {
      expect(() => decode(value)).toThrow(/is not a host or host:port/);
    }
  });

  test("encodes back to a value that reads the same", () => {
    const encode = Schema.encodeSync(DestinationPolicyFromString);
    for (const value of ["all", "", "localhost:4712,[::1],10.0.0.1"]) {
      expect(decode(encode(decode(value)))).toEqual(decode(value));
    }
  });
});

describe("fromConfig", () => {
  const read = (env: Record<string, string>) =>
    Effect.runSyncExit(
      fromConfig("ALLOW").parse(ConfigProvider.fromUnknown(env)),
    );

  test("unset is public addresses only", () => {
    expect(read({})).toEqual(Exit.succeed(publicOnly));
  });

  test("reads the setting", () => {
    expect(read({ ALLOW: "all" })).toEqual(Exit.succeed(anyDestination));
    expect(read({ ALLOW: "localhost:4712" })).toEqual(
      Exit.succeed(
        new PublicDestinations({
          exceptions: [new Exception({ host: "localhost", port: 4712 })],
        }),
      ),
    );
  });

  test("fails on a value that does not read, rather than falling back", () => {
    expect(Exit.isFailure(read({ ALLOW: "http://localhost" }))).toBe(true);
  });
});

describe("refusalsIn and admit", () => {
  const routing = Schema.decodeUnknownSync(RoutingDefinition)({
    destinations: {
      app: { url: "http://10.0.0.1/hooks/app" },
      metadata: { url: "http://169.254.169.254/latest/meta-data/" },
      public: { url: "https://example.com/hooks" },
    },
    connections: [],
  });

  test("names every refused destination, and only those", () => {
    expect(
      refusalsIn(publicOnly, routing).map((refused) => refused.destination),
    ).toEqual(["app", "metadata"]);
    expect(refusalsIn(anyDestination, routing)).toEqual([]);
  });

  test("says the same about a URL as a refused attempt does", () => {
    const [app] = refusalsIn(publicOnly, routing);
    const attempt = refusalFor(publicOnly, "http://10.0.0.1/hooks/app");
    expect(app && describeRefusal(app)).toBe(
      "refused to send to http://10.0.0.1/hooks/app: 10.0.0.1 is a private address, and this stack sends only to public addresses",
    );
    expect(Option.map(attempt, describeRefusal)).toEqual(
      Option.some(app ? describeRefusal(app) : ""),
    );
  });

  it.effect("admit fails with every refusal in its message", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(admit(publicOnly, routing));

      expect(error._tag).toBe("DestinationRefused");
      expect(error.refusals).toHaveLength(2);
      expect(error.message).toBe(
        [
          "The routing was not applied. A destination it names is refused:",
          "  app: refused to send to http://10.0.0.1/hooks/app: 10.0.0.1 is a private address, and this stack sends only to public addresses",
          "  metadata: refused to send to http://169.254.169.254/latest/meta-data/: 169.254.169.254 is a link-local address, and this stack sends only to public addresses",
        ].join("\n"),
      );
    }),
  );

  it.effect("admit lets routing with only public destinations through", () =>
    admit(
      publicOnly,
      Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: { public: { url: "https://example.com/hooks" } },
        connections: [],
      }),
    ),
  );
});
