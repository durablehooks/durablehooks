/**
 * Which destination URLs the cloud may send to: every spelling of an
 * address that is not public is refused as what it is, a public one is
 * allowed, and routing names the first destination it would refuse,
 * passing over those a machine sends.
 */
import { describe, expect, test } from "bun:test";
import { Option, Schema } from "effect";
import {
  refusal,
  refusedDestination,
} from "../src/domain/DestinationAddress.ts";
import type { RefusalKind } from "../src/domain/RefusalKind.ts";
import { RoutingDefinition } from "../src/domain/RoutingDefinition.ts";

const decode = Schema.decodeUnknownSync(RoutingDefinition);

const kindOf = (url: string): RefusalKind | undefined =>
  Option.getOrUndefined(Option.map(refusal(url), (found) => found.kind));

const messageOf = (url: string): string =>
  Option.match(refusal(url), {
    onNone: () => "",
    onSome: (found) => found.message,
  });

const refused: ReadonlyArray<readonly [string, RefusalKind]> = [
  // This machine, in every spelling WHATWG reads as it.
  ["http://localhost:3000/hooks", "this-machine"],
  ["http://LOCALHOST./", "this-machine"],
  ["http://localhost../", "this-machine"],
  ["http://api.localhost/", "this-machine"],
  ["http://127.0.0.1/", "this-machine"],
  ["http://127.255.255.254:8080/", "this-machine"],
  ["http://2130706433/", "this-machine"],
  ["http://0177.0.0.1/", "this-machine"],
  ["http://0x7f.1/", "this-machine"],
  ["http://0x7f000001/", "this-machine"],
  ["http://127.1/", "this-machine"],
  ["http://127.1../", "this-machine"],
  ["http://127.0.0.1../", "this-machine"],
  ["http://%31%32%37.0.0.1/", "this-machine"],
  ["http://0.0.0.0/", "this-machine"],
  ["http://0/", "this-machine"],
  ["http://[::1]/", "this-machine"],
  ["http://[0:0:0:0:0:0:0:1]/", "this-machine"],
  ["http://[::]/", "this-machine"],
  ["http://[::ffff:127.0.0.1]/", "this-machine"],
  ["http://[::ffff:7f00:1]/", "this-machine"],
  ["http://[::127.0.0.1]/", "this-machine"],
  ["http://[64:ff9b::7f00:1]/", "this-machine"],
  ["https://example.com@127.0.0.1/", "this-machine"],
  // Not on the internet.
  ["http://10.0.0.1/", "private"],
  ["http://100.64.0.1/", "private"],
  ["http://169.254.169.254/latest/meta-data/", "private"],
  ["http://169.254.1.1/", "private"],
  ["http://172.16.0.1/", "private"],
  ["http://172.31.255.255/", "private"],
  ["http://192.168.1.1/", "private"],
  ["http://192.0.0.8/", "private"],
  ["http://192.0.2.1/", "private"],
  ["http://192.88.99.1/", "private"],
  ["http://198.18.0.1/", "private"],
  ["http://198.19.255.255/", "private"],
  ["http://198.51.100.7/", "private"],
  ["http://203.0.113.7/", "private"],
  ["http://224.0.0.1/", "private"],
  ["http://240.0.0.1/", "private"],
  ["http://255.255.255.255/", "private"],
  ["http://0xa000001/", "private"],
  ["http://[::ffff:10.0.0.1]/", "private"],
  ["http://[::ffff:a00:1]/", "private"],
  ["http://[::ffff:a9fe:a9fe]/", "private"],
  ["http://[::ffff:8.8.8.8]/", "private"],
  ["http://[::ffff:0:a00:1]/", "private"],
  ["http://[64:ff9b::a00:1]/", "private"],
  ["http://[64:ff9b:1::a00:1]/", "private"],
  ["http://[fd00::1]/", "private"],
  ["http://[fc00::1]/", "private"],
  ["http://[fe80::1]/", "private"],
  ["http://[fec0::1]/", "private"],
  ["http://[ff02::1]/", "private"],
  ["http://[100::1]/", "private"],
  ["http://[2001::1]/", "private"],
  ["http://[2001:db8::1]/", "private"],
  ["http://[2002:7f00:1::1]/", "private"],
  ["http://[3fff::1]/", "private"],
  ["http://[4000::1]/", "private"],
  // Names the public internet does not have.
  ["http://intranet/", "not-public-name"],
  ["http://metadata/computeMetadata/v1/", "not-public-name"],
  ["http://intranet./", "not-public-name"],
  ["http://metadata.google.internal/", "not-public-name"],
  ["http://printer.local/", "not-public-name"],
  ["http://nas.lan/", "not-public-name"],
  ["http://router.home.arpa/", "not-public-name"],
  ["http://app.test/", "not-public-name"],
  ["http://shop.example/", "not-public-name"],
  ["http://x.onion/", "not-public-name"],
  ["http://BOX.CORP./", "not-public-name"],
  // What is never a delivery at all.
  ["not a url", "unreadable"],
  ["ftp://example.com/hooks", "scheme"],
  ["javascript:alert(1)", "scheme"],
  ["https://user:secret@example.com/hooks", "credentials"],
  ["https://user@example.com/hooks", "credentials"],
];

const allowed: ReadonlyArray<string> = [
  "https://example.com/hooks",
  "http://example.com:8080/",
  "https://hooks.example.com./in",
  "https://93.184.216.34/",
  "http://8.8.8.8:9000/",
  "http://172.32.0.1/",
  "http://172.15.255.255/",
  "http://100.128.0.1/",
  "http://11.0.0.1/",
  "https://[2606:4700:4700::1111]/",
  "https://[2a00:1450:4001:80b::200e]/",
  "https://xn--nxasmq6b.com/",
  "https://localhost.example.com/",
];

describe("refusal", () => {
  test.each(refused)("refuses %s as %s", (url, kind) => {
    expect(kindOf(url)).toBe(kind);
  });

  test.each(allowed)("allows %s", (url) => {
    expect(kindOf(url)).toBeUndefined();
  });

  test("an address on this machine is pointed to dh listen", () => {
    const message = messageOf("http://localhost:3000/webhooks/stripe?x=1");
    expect(message).toContain("http://localhost:3000");
    expect(message).toContain('via: "listen"');
    expect(message).toContain("dh listen");
    expect(message).not.toContain("/webhooks");
    expect(message).not.toContain("x=1");
  });

  test("an address hidden in another spelling is named as it is read", () => {
    expect(messageOf("http://0x7f.1/")).toContain("http://127.0.0.1");
    expect(messageOf("http://[::ffff:127.0.0.1]/")).toContain(
      "127.0.0.1, written as IPv6",
    );
  });

  test("a private address names its range and how to reach it", () => {
    const message = messageOf("http://10.1.2.3:8080/hooks");
    expect(message).toContain("10.0.0.0/8");
    expect(message).toContain("a private network");
    expect(message).toContain('via: "listen"');
    expect(message).toContain("dh listen --allow-host 10.1.2.3");
  });

  test("the metadata address is said to be it", () => {
    const message = messageOf("http://169.254.169.254/latest/meta-data/");
    expect(message).toContain("metadata address");
    expect(message).not.toContain("--allow-host");
  });

  test("a range that is no one's network suggests no way to reach it", () => {
    const message = messageOf("http://192.0.2.1/");
    expect(message).toContain("192.0.2.0/24");
    expect(message).not.toContain("dh listen");
  });

  test("a name with no dot says so, and how to reach it", () => {
    const message = messageOf("http://intranet/");
    expect(message).toContain("no dot");
    expect(message).toContain("dh listen --allow-host intranet");
  });

  test("a private top-level domain is named", () => {
    expect(messageOf("http://metadata.google.internal/")).toContain(
      ".internal",
    );
  });

  test("credentials are refused without quoting them", () => {
    const message = messageOf("https://user:hunter2@example.com/hooks");
    expect(message).toContain("user name or password");
    expect(message).not.toContain("hunter2");
  });
});

describe("refusedDestination", () => {
  test("names the first destination the cloud would refuse", () => {
    const definition = decode({
      destinations: {
        mine: { url: "http://localhost:3000/hooks", via: "listen" },
        audit: { url: "https://audit.example.com/in" },
        billing: { url: "http://10.0.0.5/billing" },
        later: { url: "http://localhost/" },
      },
      connections: [],
    });

    const found = Option.getOrUndefined(refusedDestination(definition));
    expect(found?._tag).toBe("InvalidDestination");
    expect(found?.destination).toBe("billing");
    expect(found?.field).toBe("url");
    expect(found?.message).toContain("10.0.0.0/8");
    expect(found?.message).not.toContain("destinations.");
  });

  test("passes over a destination a machine sends", () => {
    const definition = decode({
      destinations: {
        mine: { url: "http://localhost:3000/hooks", via: "listen" },
        office: { url: "http://192.168.1.20/hooks", via: "listen" },
        audit: { url: "https://audit.example.com/in" },
      },
      connections: [],
    });

    expect(Option.isNone(refusedDestination(definition))).toBe(true);
  });

  test("refuses nothing in empty routing", () => {
    expect(Option.isNone(refusedDestination(RoutingDefinition.empty))).toBe(
      true,
    );
  });
});
