/**
 * The source offered for capturing webhooks before anything is set up:
 * never one routing forwards or verifies, and the same while routing is.
 */
import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import * as CaptureSource from "../src/domain/CaptureSource.ts";
import { RoutingDefinition } from "../src/domain/RoutingDefinition.ts";

const decode = Schema.decodeUnknownSync(RoutingDefinition);

describe("CaptureSource.suggest", () => {
  test("a fresh environment is offered inbox", () => {
    expect(String(CaptureSource.suggest(RoutingDefinition.empty))).toBe(
      "inbox",
    );
  });

  test("a source connected to a handler is never offered", () => {
    const routing = decode({
      destinations: { app: { url: "https://app.example.com/hooks" } },
      connections: [{ source: "inbox", destination: "app" }],
    });
    expect(String(CaptureSource.suggest(routing))).toBe("inbox-2");
  });

  test("a source routing verifies, even with no connection, is never offered", () => {
    const routing = decode({
      destinations: {},
      connections: [],
      sources: { inbox: { verify: "stripe" }, "inbox-2": {} },
    });
    expect(String(CaptureSource.suggest(routing))).toBe("inbox-3");
  });

  test("the first free name is taken, not one after the highest", () => {
    const routing = decode({
      destinations: { app: { url: "https://app.example.com/hooks" } },
      connections: [{ source: "inbox-2", destination: "app" }],
    });
    expect(String(CaptureSource.suggest(routing))).toBe("inbox");
  });

  test("other sources and destination names change nothing", () => {
    const routing = decode({
      destinations: { inbox: { url: "https://app.example.com/hooks" } },
      connections: [{ source: "stripe", destination: "inbox" }],
      sources: { stripe: { verify: "stripe" } },
    });
    expect(String(CaptureSource.suggest(routing))).toBe("inbox");
  });

  test("the same routing gives the same name", () => {
    const routing = decode({
      destinations: { app: { url: "https://app.example.com/hooks" } },
      connections: [{ source: "inbox", destination: "app" }],
    });
    expect(CaptureSource.suggest(routing)).toBe(
      CaptureSource.suggest(
        decode(Schema.encodeSync(RoutingDefinition)(routing)),
      ),
    );
  });
});

describe("CaptureSource.urlOf", () => {
  test("the source follows the environment's address", () => {
    expect(
      CaptureSource.urlOf(
        "https://in.example.com/in/quiet-fox/",
        CaptureSource.suggest(RoutingDefinition.empty),
      ),
    ).toBe("https://in.example.com/in/quiet-fox/inbox");
  });
});
