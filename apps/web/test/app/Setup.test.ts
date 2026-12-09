/**
 * The rules of Get started, as tables: which steps an environment has and
 * which is done, the one to work on, the name a destination is connected
 * as, whether the newest request is replayed once its source is
 * connected, what a delivery last came to in words, the command that
 * sends the first webhook, and the providers offered, each with where its
 * address goes.
 */
import { describe, expect, test } from "bun:test";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import { DateTime } from "effect";
import * as Setup from "../../src/app/domain/Setup.ts";
import { delivery, now, routing } from "./fixtures.ts";

const facts = (overrides: Partial<Setup.Facts> = {}): Setup.Facts => ({
  received: false,
  connected: false,
  listening: null,
  delivered: false,
  ...overrides,
});

describe("the steps", () => {
  test.each([
    ["nothing yet: sending is the step", facts(), "send"],
    ["a webhook came: connecting it", facts({ received: true }), "connect"],
    [
      "connected: waiting for a delivery",
      facts({ received: true, connected: true }),
      "deliver",
    ],
    [
      "connected through a machine not listening: the machine",
      facts({ received: true, connected: true, listening: false }),
      "listen",
    ],
    [
      "a machine listening: waiting for a delivery",
      facts({ received: true, connected: true, listening: true }),
      "deliver",
    ],
    [
      "delivered: none left",
      facts({ received: true, connected: true, delivered: true }),
      undefined,
    ],
  ] as const)("%s", (_, given, current) => {
    expect(Setup.current(Setup.steps(given))).toBe(current);
  });

  test("Start listening is a step only where a machine is called for", () => {
    expect(Setup.steps(facts()).map((step) => step.id)).toEqual([
      "send",
      "connect",
      "deliver",
    ]);
    expect(
      Setup.steps(facts({ listening: false })).map((step) => step.id),
    ).toEqual(["send", "connect", "listen", "deliver"]);
  });

  test("a done step shows its control only when opened again; the current one always", () => {
    const [send, connect] = Setup.steps(facts({ received: true }));
    expect(send && Setup.isOpen(send, "connect", null)).toBe(false);
    expect(send && Setup.isOpen(send, "connect", "send")).toBe(true);
    expect(connect && Setup.isOpen(connect, "connect", null)).toBe(true);
    // A step not done is never "opened again": it is not reached yet.
    expect(connect && Setup.isOpen(connect, "send", "connect")).toBe(false);
  });
});

describe("whether a machine is called for", () => {
  const viaListen = routing({
    destinations: {
      app: { url: "http://localhost:3000/webhooks", via: "listen" },
    },
    connections: [{ source: "hello", destination: "app" }],
  });
  const direct = routing({
    destinations: { app: { url: "http://localhost:3000/webhooks" } },
    connections: [{ source: "hello", destination: "app" }],
  });
  test.each([
    ["any other environment: never", "other", true, viaListen, true, null],
    ["the person's own, hosted: always", "own", true, undefined, false, false],
    ["the person's own, hosted, online", "own", true, direct, true, true],
    ["sign-in off, routing direct: not", "own", false, direct, false, null],
    ["sign-in off, routing unread: not", "own", false, undefined, false, null],
    [
      "sign-in off, routing through a machine",
      "own",
      false,
      viaListen,
      false,
      false,
    ],
  ] as const)("%s", (_, whose, signIn, applied, online, expected) => {
    expect(Setup.listeningOf({ whose, signIn, routing: applied, online })).toBe(
      expected,
    );
  });
});

describe("the destination's name", () => {
  test.each([
    ["none yet: app", [], "https://example.com/hooks", "app"],
    [
      "the same address: the destination that has it",
      [{ name: "billing", url: "https://example.com/hooks" }],
      " https://example.com/hooks ",
      "billing",
    ],
    [
      "app taken by another address: app-2",
      [{ name: "app", url: "https://one.example.com" }],
      "https://two.example.com",
      "app-2",
    ],
    [
      "app and app-2 taken: app-3",
      [
        { name: "app", url: "https://one.example.com" },
        { name: "app-2", url: "https://two.example.com" },
      ],
      "https://three.example.com",
      "app-3",
    ],
    [
      "a gap is filled",
      [
        { name: "app", url: "https://one.example.com" },
        { name: "app-3", url: "https://three.example.com" },
      ],
      "https://two.example.com",
      "app-2",
    ],
  ] as const)("%s", (_, destinations, url, name) => {
    expect(Setup.destinationName(destinations, url)).toBe(name);
  });

  test("routing's destinations, as names and addresses", () => {
    expect(Setup.destinationsOf(routing())).toEqual([
      { name: "billing", url: "https://api.acme.test/hooks" },
      { name: "audit", url: "https://audit.acme.test/in" },
    ]);
    expect(Setup.destinationsOf(undefined)).toEqual([]);
  });
});

describe("replaying after connecting", () => {
  const newest = { id: "req_1", source: "hello", held: false };
  test.each([
    ["the newest, of that source, with no delivery", newest, undefined, true],
    [
      "one received after the newest delivery has none: replayed",
      newest,
      { requestId: "req_0" },
      true,
    ],
    [
      "not one that has a delivery: a replay would send it again",
      newest,
      { requestId: "req_1" },
      false,
    ],
    [
      "not a request of another source",
      { ...newest, source: "x" },
      undefined,
      false,
    ],
    ["never a held one", { ...newest, held: true }, undefined, false],
    ["nothing to replay", undefined, undefined, false],
  ] as const)("%s", (_, request, latest, replays) => {
    expect(
      Setup.replayAfterConnect({ source: "hello", newest: request, latest }),
    ).toBe(replays);
  });
});

describe("what a delivery came to", () => {
  test.each([
    [
      "delivered: its answer and how long it took",
      delivery(1, {
        status: "delivered",
        responseStatus: 200,
        lastDurationMillis: 84,
      }),
      "200 OK · 84 ms",
    ],
    [
      "retrying: what it answered, and when it is next tried",
      delivery(1, {
        status: "pending",
        attemptCount: 1,
        lastOutcome: "Responded",
        responseStatus: 503,
        readyAt: DateTime.makeUnsafe("2026-11-27T12:04:00Z"),
      }),
      "503 Service Unavailable · Retrying, next attempt in 4 min",
    ],
    [
      "failed: it timed out",
      delivery(1, { lastOutcome: "TimedOut", responseStatus: null }),
      "Timed out · Failed",
    ],
    [
      "not tried yet",
      delivery(1, { status: "pending", lastOutcome: null }),
      "Pending",
    ],
  ] as const)("%s", (_, given, line) => {
    expect(Setup.answerLine(given, now)).toBe(line);
  });

  test("a request is named by its event type, or its method and path", () => {
    expect(
      Setup.requestTitle({
        eventType: "hello.sent",
        method: "POST",
        path: "/hello",
      }),
    ).toBe("hello.sent");
    expect(
      Setup.requestTitle({ eventType: null, method: "POST", path: "/hello" }),
    ).toBe("POST /hello");
  });
});

describe("sending the first webhook", () => {
  test("the command posts JSON with an event type to the source hello", () => {
    expect(Setup.curlCommand("https://in.acme.test/in/k3v8q2x9")).toBe(
      [
        "curl -X POST 'https://in.acme.test/in/k3v8q2x9/hello'",
        "  -H 'content-type: application/json'",
        `  --data-raw '{"type":"hello.sent"}'`,
      ].join(" \\\n"),
    );
  });

  test("every preset is offered, in the registry's order", () => {
    expect(Setup.providers.map((each) => each.name)).toEqual([
      ...Presets.presetNames,
    ]);
  });

  test.each([
    ["stripe", "Developers, Webhooks, Add destination"],
    [
      "github",
      "the repository's or organization's Settings, Webhooks, Add webhook, Payload URL",
    ],
    [
      "gitlab",
      "the project's or group's Settings, Webhooks, Add new webhook, URL",
    ],
    ["shopify", "Settings, Notifications, Webhooks, Create webhook, URL"],
    [
      "svix",
      "the sender's webhooks portal (Clerk: Webhooks, Add Endpoint; Resend: Webhooks, Add Webhook), Endpoint URL",
    ],
    ["standard-webhooks", null],
  ] as const)("%s: where its address goes", (name, addressAt) => {
    expect(Setup.providerOf(name).addressAt).toBe(addressAt);
  });

  test("an address that names no provider known chooses the first", () => {
    expect(Setup.providerOf("nope").name).toBe("stripe");
    expect(Setup.providerOf(undefined).name).toBe("stripe");
  });
});

describe("where a source is connected", () => {
  test("the source's own connection, and with no source the first", () => {
    const applied = routing({
      destinations: {
        app: { url: "https://example.com/a" },
        other: { url: "https://example.com/b" },
      },
      connections: [
        { source: "stripe", destination: "other" },
        { source: "hello", destination: "app" },
      ],
    });
    expect(Setup.connectionOf(applied, "hello")).toEqual({
      source: "hello",
      destination: "app",
      url: "https://example.com/a",
    });
    // A source routing does not connect has the step to do.
    expect(Setup.connectionOf(applied, "github")).toBeUndefined();
    expect(Setup.connectionOf(applied, null)?.source).toBe("stripe");
    expect(
      Setup.connectionOf(
        routing({ destinations: {}, connections: [] }),
        "hello",
      ),
    ).toBeUndefined();
  });
});
