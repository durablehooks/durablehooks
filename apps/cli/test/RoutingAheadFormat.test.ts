/**
 * What `dh apply` says when routing is ahead of the config file: what
 * happened, the lines to add as a config file writes them, and the other
 * way, for the file it was given.
 */
import { describe, expect, test } from "bun:test";
import {
  connectionLine,
  destinationLine,
  said,
} from "../src/RoutingAheadFormat.ts";

describe("RoutingAheadFormat", () => {
  const cases: ReadonlyArray<
    readonly [string, Parameters<typeof destinationLine>[0], string]
  > = [
    [
      "a destination the cloud sends to",
      { name: "app", url: "https://app.example.com/webhooks", via: "dispatch" },
      '    app: { url: "https://app.example.com/webhooks" },',
    ],
    [
      "one a machine sends to",
      { name: "laptop", url: "http://localhost:3000/hooks", via: "listen" },
      '    laptop: { url: "http://localhost:3000/hooks", via: "listen" },',
    ],
    [
      "a name that is no identifier, quoted",
      { name: "my-app", url: "https://x.example.com/", via: "dispatch" },
      '    "my-app": { url: "https://x.example.com/" },',
    ],
  ];
  for (const [what, destination, line] of cases) {
    test(`${what} is written as its entry in destinations`, () => {
      expect(destinationLine(destination)).toBe(line);
    });
  }

  test("a connection is written as its entry in connections", () => {
    expect(connectionLine({ source: "hello", destination: "app" })).toBe(
      '    { source: "hello", destination: "app" },',
    );
  });

  test("said whole: what happened, what to add, and --force", () => {
    expect(
      said(
        {
          destinations: [
            {
              name: "app",
              url: "https://app.example.com/webhooks",
              via: "dispatch",
            },
          ],
          connections: [{ source: "hello", destination: "app" }],
        },
        "durablehooks.config.ts",
      ),
    ).toBe(
      [
        "Routing refused (unchanged): durablehooks.config.ts leaves out what was added since it was last applied.",
        "Add to destinations:",
        '    app: { url: "https://app.example.com/webhooks" },',
        "Add to connections:",
        '    { source: "hello", destination: "app" },',
        "Or replace routing, removing them: dh apply --force",
      ].join("\n"),
    );
  });

  test("only connections, for another file, names that file in --force", () => {
    expect(
      said(
        {
          destinations: [],
          connections: [{ source: "github", destination: "app" }],
        },
        "other.config.ts",
      ),
    ).toBe(
      [
        "Routing refused (unchanged): other.config.ts leaves out what was added since it was last applied.",
        "Add to connections:",
        '    { source: "github", destination: "app" },',
        "Or replace routing, removing them: dh apply -c other.config.ts --force",
      ].join("\n"),
    );
  });

  test("a path a shell would split is quoted in the command to paste", () => {
    const last = (path: string) =>
      said({ destinations: [], connections: [] }, path).split("\n").at(-1);
    expect(last("my configs/hooks.config.ts")).toBe(
      "Or replace routing, removing them: dh apply -c 'my configs/hooks.config.ts' --force",
    );
    expect(last("it's.config.ts")).toBe(
      "Or replace routing, removing them: dh apply -c 'it'\\''s.config.ts' --force",
    );
  });
});
