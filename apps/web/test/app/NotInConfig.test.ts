/**
 * What Connections marks Not in config: what was added here, only where a
 * config file is behind it, and each connection on its destination's row.
 */
import { describe, expect, test } from "bun:test";
import * as NotInConfig from "../../src/app/domain/NotInConfig.ts";
import { routing } from "./fixtures.ts";

/** Applied from a file: billing, with stripe sent there. */
const fromFile = {
  destinations: { billing: { url: "https://api.acme.test/hooks" } },
  connections: [{ source: "stripe", destination: "billing" }],
};

/** Applied from a file, then app added here with hello sent to it. */
const fileThenApp = {
  destinations: {
    ...fromFile.destinations,
    app: { url: "https://app.acme.test/webhooks" },
  },
  connections: [
    ...fromFile.connections,
    { source: "hello", destination: "app" },
  ],
};

const appAdded = {
  destinations: ["app"],
  connections: [{ source: "hello", destination: "app" }],
};

describe("what is not in the config file", () => {
  test.each([
    ["nothing added: nothing marked", routing(fromFile), NotInConfig.none],
    [
      "a destination and its connection added beside a file's routing",
      routing(fileThenApp, appAdded),
      appAdded,
    ],
    [
      "a connection added to a destination the file has",
      routing(
        {
          ...fromFile,
          connections: [
            ...fromFile.connections,
            { source: "shopify", destination: "billing" },
          ],
        },
        {
          destinations: [],
          connections: [{ source: "shopify", destination: "billing" }],
        },
      ),
      {
        destinations: [],
        connections: [{ source: "shopify", destination: "billing" }],
      },
    ],
    [
      "everything added here, no file: nothing marked",
      routing(
        {
          destinations: { app: { url: "https://app.acme.test/webhooks" } },
          connections: [{ source: "hello", destination: "app" }],
        },
        appAdded,
      ),
      NotInConfig.none,
    ],
    [
      "nothing in routing at all: nothing marked",
      routing({ destinations: {}, connections: [] }),
      NotInConfig.none,
    ],
  ])("%s", (_, applied, expected) => {
    const out = NotInConfig.of(applied);
    expect({
      destinations: [...out.destinations],
      connections: out.connections.map((each) => ({ ...each })),
    }).toEqual({
      destinations: [...expected.destinations],
      connections: expected.connections.map((each) => ({ ...each })),
    });
  });

  test("a file's source that says how it verifies is a file behind", () => {
    const withSources = routing(
      {
        destinations: { app: { url: "https://app.acme.test/webhooks" } },
        connections: [{ source: "hello", destination: "app" }],
        sources: { stripe: { verify: "stripe" } },
      },
      appAdded,
    );
    expect(NotInConfig.of(withSources).destinations).toEqual(["app"]);
  });
});

describe("what a destination's row marks", () => {
  const notInConfig = {
    destinations: ["app"],
    connections: [
      { source: "hello", destination: "app" },
      { source: "shopify", destination: "billing" },
    ],
  };

  test.each([
    [
      "app",
      {
        destination: true,
        connections: [{ source: "hello", destination: "app" }],
      },
    ],
    [
      "billing",
      {
        destination: false,
        connections: [{ source: "shopify", destination: "billing" }],
      },
    ],
    ["audit", null],
  ])("%s", (name, expected) => {
    expect(NotInConfig.ofDestination(notInConfig, name)).toEqual(expected);
  });
});
