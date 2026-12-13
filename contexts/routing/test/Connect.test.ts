/**
 * Connecting one source to one destination, as a rule on a definition:
 * what it adds, what it refuses, and what of `added` a definition applied
 * whole leaves out.
 */
import { describe, expect, test } from "bun:test";
import { Result, Schema } from "effect";
import * as Added from "../src/domain/Added.ts";
import { connect, ConnectRequest } from "../src/domain/Connect.ts";
import { RoutingDefinition } from "../src/domain/RoutingDefinition.ts";

const decode = Schema.decodeUnknownSync(RoutingDefinition);
const request = Schema.decodeUnknownSync(ConnectRequest);

const definition = decode({
  destinations: {
    billing: { url: "https://billing.example.com/in" },
    laptop: { url: "http://localhost:3000/hooks", via: "listen" },
  },
  connections: [{ source: "stripe", destination: "billing" }],
  sources: { stripe: { verify: "stripe" } },
});

/** The plain form of a definition, to compare. */
const plain = (routing: RoutingDefinition) =>
  Schema.encodeSync(RoutingDefinition)(routing);

describe("connect", () => {
  test("a new destination is added with its URL, and the source connected to it", () => {
    const connected = Result.getOrThrow(
      connect(
        definition,
        request({
          source: "hello",
          destination: "app",
          url: "https://app.example.com/webhooks",
        }),
      ),
    );

    expect(plain(connected.definition)).toEqual({
      destinations: {
        billing: { url: "https://billing.example.com/in" },
        laptop: { url: "http://localhost:3000/hooks", via: "listen" },
        app: { url: "https://app.example.com/webhooks" },
      },
      connections: [
        { source: "stripe", destination: "billing" },
        { source: "hello", destination: "app" },
      ],
      sources: { stripe: { verify: "stripe" } },
    });
    expect(String(connected.destination)).toBe("app");
    expect(connected.connection).toMatchObject({
      source: "hello",
      destination: "app",
    });
  });

  test("a new destination a machine sends to keeps via", () => {
    const connected = Result.getOrThrow(
      connect(
        definition,
        request({
          source: "hello",
          destination: "mine",
          url: "http://localhost:4000/in",
          via: "listen",
        }),
      ),
    );

    expect(plain(connected.definition).destinations["mine"]).toEqual({
      url: "http://localhost:4000/in",
      via: "listen",
    });
  });

  test("an existing destination, named alone or with its own URL, gains only the connection", () => {
    for (const asked of [
      { source: "github", destination: "billing" },
      {
        source: "github",
        destination: "billing",
        url: "https://billing.example.com/in",
      },
      {
        source: "github",
        destination: "laptop",
        url: "http://localhost:3000/hooks",
        via: "listen",
      },
    ]) {
      const connected = Result.getOrThrow(connect(definition, request(asked)));

      expect(connected.destination).toBeUndefined();
      expect(connected.connection).toMatchObject({
        source: "github",
        destination: asked.destination,
      });
      expect(plain(connected.definition).destinations).toEqual(
        plain(definition).destinations,
      );
      expect(connected.definition.connections).toHaveLength(2);
    }
  });

  test("a connection already there changes nothing", () => {
    const connected = Result.getOrThrow(
      connect(
        definition,
        request({
          source: "stripe",
          destination: "billing",
          url: "https://billing.example.com/in",
        }),
      ),
    );

    expect(connected.destination).toBeUndefined();
    expect(connected.connection).toBeUndefined();
    expect(connected.definition).toBe(definition);
  });

  test("an explicit listener cannot reuse a cloud destination by name", () => {
    const result = connect(
      definition,
      request({ source: "github", destination: "billing", via: "listen" }),
    );
    expect(Result.isFailure(result) && result.failure).toMatchObject({
      _tag: "DestinationExists",
    });
  });

  test("an existing destination is never changed: another URL or sender is refused", () => {
    const otherUrl = connect(
      definition,
      request({
        source: "github",
        destination: "billing",
        url: "https://elsewhere.example.com/in",
      }),
    );
    const otherSender = connect(
      definition,
      request({
        source: "github",
        destination: "laptop",
        url: "http://localhost:3000/hooks",
      }),
    );

    expect(Result.isFailure(otherUrl) && otherUrl.failure).toMatchObject({
      _tag: "DestinationExists",
      name: "billing",
      message:
        "Destination billing already sends to https://billing.example.com/in. Use another name.",
    });
    expect(Result.isFailure(otherSender) && otherSender.failure).toMatchObject({
      _tag: "DestinationExists",
      name: "laptop",
      message:
        "Destination laptop is already sent from a machine running dh listen. Use another name.",
    });
  });

  test("a destination not there and no URL is not found", () => {
    const missing = connect(
      definition,
      request({ source: "hello", destination: "app" }),
    );

    expect(Result.isFailure(missing) && missing.failure).toMatchObject({
      _tag: "DestinationNotFound",
      name: "app",
    });
  });
});

describe("connect with verify", () => {
  const routing = decode({
    destinations: {
      billing: { url: "https://billing.example.com/in" },
      app: { url: "https://app.example.com/webhooks" },
    },
    connections: [
      { source: "stripe", destination: "billing" },
      { source: "open", destination: "app" },
      { source: "watched", destination: "app" },
    ],
    sources: {
      stripe: { verify: "stripe" },
      watched: { verify: { as: "stripe", mode: "report" } },
    },
  });
  const refusedAsInUse = (result: ReturnType<typeof connect>) =>
    expect(Result.isFailure(result) && result.failure).toMatchObject({
      _tag: "SourceExists",
    });

  test("a new source enforces the preset in the same write as its route, and nothing else changes", () => {
    const connected = Result.getOrThrow(
      connect(
        routing,
        request({
          source: "orders",
          verify: "shopify",
          destination: "shop",
          url: "https://shop.example.com/hooks",
        }),
      ),
    );

    const before = plain(routing);
    const after = plain(connected.definition);
    expect(after.sources).toEqual({
      ...before.sources,
      orders: { verify: "shopify" },
    });
    expect(after.connections).toEqual([
      ...before.connections,
      { source: "orders", destination: "shop" },
    ]);
    expect(after.destinations).toEqual({
      ...before.destinations,
      shop: { url: "https://shop.example.com/hooks" },
    });
    expect(connected.verification).toEqual({
      name: request({ source: "orders", destination: "shop" }).source,
      verify: "shopify",
    });
  });

  test("a source that already enforces the same preset gains only the connection", () => {
    const connected = Result.getOrThrow(
      connect(
        routing,
        request({ source: "stripe", verify: "stripe", destination: "app" }),
      ),
    );

    expect(connected.verification).toBeUndefined();
    expect(plain(connected.definition).sources).toEqual(plain(routing).sources);
    expect(connected.connection).toMatchObject({
      source: "stripe",
      destination: "app",
    });
  });

  test("an unverified source, another preset, or report mode is refused and never overwritten", () => {
    for (const asked of [
      { source: "open", verify: "stripe", destination: "app" },
      { source: "stripe", verify: "github", destination: "billing" },
      { source: "watched", verify: "stripe", destination: "billing" },
    ]) {
      const result = connect(routing, request(asked));
      refusedAsInUse(result);
      expect(Result.isFailure(result) && result.failure.message).toContain(
        `enforce ${asked.verify}`,
      );
    }
  });

  test("provider setup's exclusive reservation is refused over a source a person connected", () => {
    const connected = Result.getOrThrow(
      connect(
        routing,
        request({ source: "sales", verify: "polar", destination: "app" }),
      ),
    ).definition;

    refusedAsInUse(
      connect(
        connected,
        request({
          source: "sales",
          verify: "polar",
          exclusive: true,
          destination: "app",
        }),
      ),
    );
  });

  test("connecting a verified source without verify keeps its preset", () => {
    const connected = Result.getOrThrow(
      connect(routing, request({ source: "stripe", destination: "app" })),
    );

    expect(plain(connected.definition).sources).toEqual(plain(routing).sources);
  });

  test("a refused destination adds no verification either", () => {
    const result = connect(
      routing,
      request({
        source: "orders",
        verify: "shopify",
        destination: "billing",
        url: "https://elsewhere.example.com/in",
      }),
    );

    expect(Result.isFailure(result) && result.failure).toMatchObject({
      _tag: "DestinationExists",
    });
  });
});

describe("Added", () => {
  const connection = (source: string, destination: string) =>
    Schema.decodeUnknownSync(RoutingDefinition)({
      destinations: { [destination]: { url: "https://x.example.com" } },
      connections: [{ source, destination }],
    }).connections[0]!;
  const added = Added.including(Added.Added.none, {
    destination: definition.connections[0]!.destination,
    connection: connection("hello", "billing"),
  });

  test("provider verification survives equivalent config forms but cannot silently change", () => {
    const name = request({ source: "sales", destination: "billing" }).source;
    const verification = { name, verify: "polar" };
    const protectedSource = Added.including(Added.Added.none, { verification });
    const missing = (verify: unknown) =>
      Added.leftOut(
        protectedSource,
        decode({
          destinations: {},
          connections: [],
          sources: { sales: { verify } },
        }),
      ).sources;
    expect(missing("polar")).toEqual([]);
    expect(missing({ as: "polar" })).toEqual([]);
    expect(missing({ as: "polar", mode: "enforce" })).toEqual([]);
    for (const value of [
      "github",
      { as: "polar", mode: "report" },
      { as: "polar", toleranceSeconds: 1 },
    ])
      expect(missing(value)).toEqual([verification]);
    expect(
      Added.leftOut(protectedSource, RoutingDefinition.empty).sources,
    ).toEqual([verification]);
  });

  test("including appends what is new, once", () => {
    const again = Added.including(added, {
      destination: definition.connections[0]!.destination,
      connection: connection("hello", "billing"),
    });

    expect(again.destinations.map(String)).toEqual(["billing"]);
    expect(again.connections).toHaveLength(1);
  });

  test("a definition that has everything added leaves nothing out", () => {
    const whole = decode({
      destinations: { billing: { url: "https://other.example.com" } },
      connections: [{ source: "hello", destination: "billing" }],
    });

    expect(Added.isNothing(Added.leftOut(added, whole))).toBe(true);
  });

  test("a definition without them leaves out each, and the destination a connection needs", () => {
    const withDestination = decode({
      destinations: { billing: { url: "https://billing.example.com/in" } },
      connections: [],
    });
    const without = decode({ destinations: {}, connections: [] });
    const connectionOnly = Added.including(Added.Added.none, {
      connection: connection("hello", "billing"),
    });

    expect(Added.leftOut(added, withDestination)).toMatchObject({
      destinations: [],
      connections: [{ source: "hello", destination: "billing" }],
    });
    expect(Added.leftOut(added, without)).toMatchObject({
      destinations: ["billing"],
      connections: [{ source: "hello", destination: "billing" }],
    });
    expect(
      Added.leftOut(connectionOnly, without).destinations.map(String),
    ).toEqual(["billing"]);
  });
});

test("protected applies retain earlier additions and record each new target and connection once", () => {
  const extend = (before: RoutingDefinition, name: string) =>
    decode({
      ...plain(before),
      destinations: {
        ...plain(before).destinations,
        [name]: { url: "https://example.com/" + name },
      },
      connections: [
        ...before.connections,
        { source: "stripe", destination: name },
      ],
    });
  const first = extend(definition, "one");
  const second = extend(first, "two");
  const earlier = Added.protect(Added.Added.none, definition, first);
  const both = Added.protect(earlier, first, second);
  expect(both.destinations.map(String)).toEqual(["one", "two"]);
  expect(both.connections).toEqual(second.connections.slice(1));
  expect(Added.protect(both, first, second)).toEqual(both);
});
