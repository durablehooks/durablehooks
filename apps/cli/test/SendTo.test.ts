import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import * as SendTo from "../src/SendTo.ts";

describe("SendTo.refusal", () => {
  const allowed: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
    ["http://localhost:3000/webhooks", []],
    ["http://LOCALHOST:3000/webhooks", []],
    ["https://localhost/webhooks", []],
    ["http://127.0.0.1:3000/", []],
    ["http://127.42.0.9/", []],
    ["http://127.1:3000/", []],
    ["http://[::1]:3000/", []],
    ["http://[0:0:0:0:0:0:0:1]/", []],
    ["http://app.test:8080/hooks", ["app.test"]],
    ["http://APP.test/hooks", ["app.TEST"]],
    ["http://app.test:8080/hooks", ["app.test:8080"]],
    ["http://192.168.1.20:3000/", ["192.168.1.20"]],
    ["http://[fe80::1]:3000/", ["fe80::1"]],
    ["http://[fe80::1]:3000/", ["[fe80::1]"]],
    ["http://0.0.0.0:3000/", ["0.0.0.0"]],
  ];
  for (const [url, hosts] of allowed) {
    test(`sends to ${url}${hosts.length > 0 ? ` with --allow-host ${hosts.join(" ")}` : ""}`, () => {
      expect(SendTo.refusal(url, hosts)).toEqual(Option.none());
    });
  }

  const refused: ReadonlyArray<
    readonly [string, ReadonlyArray<string>, string]
  > = [
    ["https://audit.example.com/in", [], "audit.example.com"],
    ["http://192.168.1.20:3000/", [], "192.168.1.20"],
    ["http://0.0.0.0:3000/", [], "0.0.0.0"],
    ["http://localhost.example.com/", [], "localhost.example.com"],
    ["http://app.localhost/", [], "app.localhost"],
    ["http://128.0.0.1/", [], "128.0.0.1"],
    ["http://[::ffff:127.0.0.1]/", [], "::ffff:7f00:1"],
    ["http://app.test:8080/", ["other.test"], "app.test"],
    ["http://app.test:8080/", ["app.test:9090"], "app.test"],
  ];
  for (const [url, hosts, host] of refused) {
    test(`refuses ${url}${hosts.length > 0 ? ` with --allow-host ${hosts.join(" ")}` : ""}, naming ${host} and the flag`, () => {
      expect(SendTo.refusal(url, hosts)).toEqual(
        Option.some(
          `dh listen sends only to this machine, and ${host.includes(":") ? `[${host}]` : host} is not it. Start dh listen with --allow-host ${host} to send there.`,
        ),
      );
    });
  }

  test("refuses what it cannot read", () => {
    expect(SendTo.refusal("not a url", [])).toEqual(
      Option.some("dh listen could not read the URL not a url."),
    );
  });
});
