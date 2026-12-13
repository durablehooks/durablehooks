/**
 * A routing definition as a config file and the API state it: what it
 * accepts, what it refuses and in which words, and where a source's
 * webhooks go under it.
 */
import { describe, expect, test } from "bun:test";
import { Option, Schema } from "effect";
import { DestinationName, SourceName, sourceOf } from "../src/domain/Names.ts";
import {
  defaultTimeoutSeconds,
  RoutingDefinition,
  unknownKeys,
} from "../src/domain/RoutingDefinition.ts";

const decode = Schema.decodeUnknownSync(RoutingDefinition);
const stripe = SourceName.make("stripe");

const definition = decode({
  destinations: {
    billing: { url: "http://localhost:3000/webhooks/stripe" },
    audit: { url: "https://audit.example.com/in", timeoutSeconds: 5 },
  },
  connections: [
    { source: "stripe", destination: "billing" },
    { source: "stripe", destination: "audit" },
    { source: "github", destination: "audit" },
  ],
});

describe("RoutingDefinition", () => {
  test("a source's webhooks go to every destination connected to it", () => {
    expect(definition.targetsFor(stripe)).toEqual([
      {
        destination: "billing",
        url: "http://localhost:3000/webhooks/stripe",
        timeoutSeconds: 30,
        via: "dispatch",
      },
      {
        destination: "audit",
        url: "https://audit.example.com/in",
        timeoutSeconds: 5,
        via: "dispatch",
      },
    ] as never);
  });

  test("a destination by name reads as a target does, connected or not", () => {
    const listening = decode({
      destinations: {
        mine: { url: "http://localhost:3000/mine", via: "listen" },
      },
      connections: [],
    });

    expect(definition.target(DestinationName.make("audit"))).toEqual({
      destination: "audit",
      url: "https://audit.example.com/in",
      timeoutSeconds: 5,
      via: "dispatch",
    } as never);
    expect(listening.target(DestinationName.make("mine"))).toEqual({
      destination: "mine",
      url: "http://localhost:3000/mine",
      timeoutSeconds: defaultTimeoutSeconds,
      via: "listen",
    } as never);
    expect(definition.target(DestinationName.make("gone"))).toBeUndefined();
    // Not one of its own keys, though every object has it.
    expect(definition.target(DestinationName.make("constructor"))).toBe(
      undefined,
    );
  });

  test("a source with no connection goes nowhere", () => {
    expect(definition.targetsFor(SourceName.make("shopify"))).toEqual([]);
    expect(RoutingDefinition.empty.targetsFor(stripe)).toEqual([]);
  });

  test("refuses a connection to a destination that does not exist", () => {
    expect(() =>
      decode({
        destinations: {},
        connections: [{ source: "stripe", destination: "billing" }],
      }),
    ).toThrow(/there is no destination "billing"/);
  });

  test("refuses the same connection twice", () => {
    expect(() =>
      decode({
        destinations: { billing: { url: "http://localhost:3000" } },
        connections: [
          { source: "stripe", destination: "billing" },
          { source: "stripe", destination: "billing" },
        ],
      }),
    ).toThrow(/listed twice/);
  });

  test("refuses a destination URL that is not http or https", () => {
    for (const url of ["localhost:3000", "ftp://example.com", "not a url"]) {
      expect(() =>
        decode({ destinations: { billing: { url } }, connections: [] }),
      ).toThrow();
    }
  });

  test("a destination's timeout is 30 seconds unless it says otherwise", () => {
    expect(defaultTimeoutSeconds).toBe(30);
    expect(definition.destinations["billing"]?.timeoutSeconds).toBeUndefined();
    expect(definition.destinations["audit"]?.timeoutSeconds).toBe(5);
  });

  test("a timeout is a whole number of seconds from 1 to 30", () => {
    for (const timeoutSeconds of [1, 17, 30]) {
      expect(
        decode({
          destinations: {
            app: { url: "http://localhost:3000", timeoutSeconds },
          },
          connections: [],
        }).destinations["app"]?.timeoutSeconds,
      ).toBe(timeoutSeconds);
    }
    for (const timeoutSeconds of [0, 31, -1, 1.5, "10", null, Number.NaN]) {
      expect(() =>
        decode({
          destinations: {
            app: { url: "http://localhost:3000", timeoutSeconds },
          },
          connections: [],
        }),
      ).toThrow(/destinations"\]\["app"\]\["timeoutSeconds"\]/);
    }
    // A fraction is refused in the same words as a number out of range.
    for (const timeoutSeconds of [31, 1.5]) {
      expect(() =>
        decode({
          destinations: {
            app: { url: "http://localhost:3000", timeoutSeconds },
          },
          connections: [],
        }),
      ).toThrow(/a whole number of seconds from 1 to 30/);
    }
  });

  test("a destination's retries are a whole number from 0 to 20, absent unless it says", () => {
    const withRetries = (retries: unknown) =>
      decode({
        destinations: { app: { url: "http://localhost:3000", retries } },
        connections: [],
      });
    for (const retries of [0, 3, 9, 20]) {
      expect(withRetries(retries).destinations["app"]?.retries).toBe(retries);
      expect(
        withRetries(retries).target(DestinationName.make("app")),
      ).toMatchObject({ retries });
    }
    for (const retries of [-1, 21, 1.5, "3", null, Number.NaN]) {
      expect(() => withRetries(retries)).toThrow(
        /destinations"\]\["app"\]\["retries"\]/,
      );
    }
    expect(() => withRetries(21)).toThrow(/a whole number from 0 to 20/);
    // Unset, a target says nothing of retries: the schedule's, as it is.
    expect(
      definition.target(DestinationName.make("billing")),
    ).not.toHaveProperty("retries");
    expect(definition.destinations["billing"]?.retries).toBeUndefined();
  });

  test("routing stored before timeouts existed still reads, with the default", () => {
    const stored = Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.toCodecJson(RoutingDefinition)),
    )(
      JSON.stringify({
        destinations: { app: { url: "http://localhost:3000" } },
        connections: [{ source: "stripe", destination: "app" }],
      }),
    );

    expect(stored.targetsFor(stripe)[0]?.timeoutSeconds).toBe(30);
  });

  test("a destination that says via listen is sent by the listening machine", () => {
    const routing = decode({
      destinations: {
        app: { url: "http://localhost:3000/hooks", via: "listen" },
        audit: { url: "https://audit.example.com/in" },
      },
      connections: [
        { source: "stripe", destination: "app" },
        { source: "stripe", destination: "audit" },
      ],
    });

    expect(routing.destinations["app"]?.via).toBe("listen");
    expect(routing.destinations["audit"]?.via).toBeUndefined();
    expect(
      routing
        .targetsFor(stripe)
        .map((target) => [String(target.destination), target.via]),
    ).toEqual([
      ["app", "listen"],
      ["audit", "dispatch"],
    ]);
  });

  test("via is listen or absent: nothing else, not even dispatch", () => {
    for (const via of ["dispatch", "local", "", null, 1]) {
      expect(() =>
        decode({
          destinations: { app: { url: "http://localhost:3000", via } },
          connections: [],
        }),
      ).toThrow(/destinations"\]\["app"\]\["via"\]/);
    }
  });

  test("routing stored before via existed reads as sent by the dispatcher, and keeps no key", () => {
    const json = Schema.toCodecJson(RoutingDefinition);
    const stored = Schema.decodeUnknownSync(Schema.fromJsonString(json))(
      JSON.stringify({
        destinations: { app: { url: "http://localhost:3000" } },
        connections: [{ source: "stripe", destination: "app" }],
      }),
    );

    expect(stored.targetsFor(stripe)[0]?.via).toBe("dispatch");
    expect(Schema.encodeSync(json)(stored)).toEqual({
      destinations: { app: { url: "http://localhost:3000" } },
      connections: [{ source: "stripe", destination: "app" }],
    });
  });

  test("refuses names that are not lower-case slugs", () => {
    expect(() =>
      decode({
        destinations: { "My App": { url: "http://localhost:3000" } },
        connections: [],
      }),
    ).toThrow(/destination "My App"/);
  });
});

describe("sources", () => {
  const json = Schema.toCodecJson(RoutingDefinition);
  const github = SourceName.make("github");

  test("a source's verify is kept exactly as written, and read back by name", () => {
    const custom = {
      as: "hmac",
      algorithm: "sha256",
      signed: ["body"],
      mode: "report",
    };
    const routing = decode({
      sources: {
        stripe: { verify: "stripe" },
        github: { verify: { as: "github", mode: "report" } },
        internal: { verify: custom },
        quiet: {},
      },
      destinations: { app: { url: "http://localhost:3000" } },
      connections: [{ source: "stripe", destination: "app" }],
    });

    expect(routing.verifyOf(stripe)).toBe("stripe");
    expect(routing.verifyOf(github)).toEqual({ as: "github", mode: "report" });
    expect(routing.verifyOf(SourceName.make("internal"))).toEqual(custom);
    expect(routing.verifyOf(SourceName.make("quiet"))).toBeUndefined();
    expect(routing.verifyOf(SourceName.make("shopify"))).toBeUndefined();
    // Not one of its own keys, though every object has it.
    expect(routing.verifyOf(SourceName.make("constructor"))).toBeUndefined();
    expect(routing.sourceNames.map(String)).toEqual([
      "stripe",
      "github",
      "internal",
      "quiet",
    ]);
    expect(Schema.encodeSync(json)(routing)).toMatchObject({
      sources: {
        stripe: { verify: "stripe" },
        internal: { verify: custom },
        quiet: {},
      },
    });
  });

  test("routing does not read verify: a name no preset has is kept, for whoever applies it to check", () => {
    const routing = decode({
      sources: { stripe: { verify: "no-such-preset" } },
      destinations: {},
      connections: [],
    });

    expect(routing.verifyOf(stripe)).toBe("no-such-preset");
  });

  test("a source needs no connection, and a connection no source", () => {
    const routing = decode({
      sources: { github: { verify: "github" } },
      destinations: { app: { url: "http://localhost:3000" } },
      connections: [{ source: "stripe", destination: "app" }],
    });

    expect(routing.targetsFor(github)).toEqual([]);
    expect(routing.targetsFor(stripe)).toHaveLength(1);
    expect(routing.verifyOf(stripe)).toBeUndefined();
  });

  test("refuses a source whose name is not a lower-case slug, rather than dropping it", () => {
    for (const name of ["Stripe", "my source", "", "-x"]) {
      expect(() =>
        decode({
          sources: { [name]: { verify: "stripe" } },
          destinations: {},
          connections: [],
        }),
      ).toThrow(`source "${name}"`);
    }
  });

  test("refuses a verify that is not JSON", () => {
    expect(() =>
      decode({
        sources: { stripe: { verify: () => "stripe" } },
        destinations: {},
        connections: [],
      }),
    ).toThrow(/sources"\]\["stripe"\]\["verify"\]/);
  });

  test("routing stored before sources existed reads as it did, and writes back unchanged", () => {
    const stored = {
      destinations: { app: { url: "http://localhost:3000", via: "listen" } },
      connections: [{ source: "stripe", destination: "app" }],
    };
    const read = Schema.decodeUnknownSync(Schema.fromJsonString(json))(
      JSON.stringify(stored),
    );

    expect(read.sources).toBeUndefined();
    expect(read.verifyOf(stripe)).toBeUndefined();
    expect(read.sourceNames).toEqual([]);
    expect(Schema.encodeSync(json)(read)).toEqual(stored);
  });
});

describe("unknownKeys", () => {
  test("a source's misspelt key is kept, not dropped, so whoever applies routing can refuse it", () => {
    const routing = decode({
      sources: { stripe: { verfiy: "stripe" } },
      destinations: {},
      connections: [],
    });

    expect(routing.verifyOf(stripe)).toBeUndefined();
    expect(unknownKeys(routing).map((each) => each.message)).toEqual([
      'sources.stripe: "verfiy" is not a key a source takes. It takes verify.',
    ]);
  });

  test("names every key routing does not take, where it is, and what is taken there", () => {
    const found = unknownKeys({
      source: { stripe: { verify: "stripe" } },
      destinations: {
        app: { url: "http://localhost:3000", timeoutSecond: 5 },
      },
      connections: [{ source: "stripe", destination: "app", via: "listen" }],
      sources: { github: { verify: "github", mode: "report" } },
    });

    expect(found.map((each) => each.message)).toEqual([
      '"source" is not a key routing takes. It takes destinations, connections, sources.',
      'destinations.app: "timeoutSecond" is not a key a destination takes. It takes url, events, timeoutSeconds, retries, via.',
      'connections[0]: "via" is not a key a connection takes. It takes source, destination.',
      'sources.github: "mode" is not a key a source takes. It takes verify.',
    ]);
  });

  test("finds none in routing written as it should be, nor in routing read back", () => {
    const written = {
      sources: { stripe: { verify: { as: "stripe", mode: "report" } } },
      destinations: {
        app: { url: "http://localhost:3000", timeoutSeconds: 5, via: "listen" },
        audit: { url: "https://audit.example.com/in", retries: 0 },
      },
      connections: [{ source: "stripe", destination: "app" }],
    };
    expect(unknownKeys(written)).toEqual([]);
    expect(unknownKeys(decode(written))).toEqual([]);
    expect(unknownKeys(definition)).toEqual([]);
  });
});

describe("sourceOf", () => {
  test("is the first segment of the path", () => {
    expect(sourceOf("/stripe")).toEqual(Option.some(stripe));
    expect(sourceOf("/stripe/events/1")).toEqual(Option.some(stripe));
  });

  test("is None when the path names no source", () => {
    expect(Option.isNone(sourceOf("/"))).toBe(true);
    expect(Option.isNone(sourceOf("/Not A Name/x"))).toBe(true);
  });
});

test("outgoing endpoints cannot be reached from ingest or carry Slack credentials", () => {
  const url = "https://example.com/in";
  const subscription = { url, events: ["invoice.paid"] };
  const routing = (destination: unknown) => ({
    destinations: { "acme.billing": destination },
    connections: [],
  });
  expect(decode(routing(subscription)).targetsFor(stripe)).toEqual([]);
  expect(() =>
    decode({
      ...routing(subscription),
      connections: [{ source: "stripe", destination: "acme.billing" }],
    }),
  ).toThrow();
  for (const invalid of [
    { url },
    { ...subscription, events: [] },
    { ...subscription, via: "listen" },
    { ...subscription, url: "http://customer.example.org/receive" },
    { ...subscription, url: url + "?token=value" },
    { ...subscription, url: "https://hooks.slack.com/services/example" },
  ]) {
    expect(() => decode(routing(invalid))).toThrow();
  }
  expect(() =>
    decode({ destinations: { app: subscription }, connections: [] }),
  ).toThrow();
});
