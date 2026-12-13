/** A review can be shared without exposing endpoint paths or source key material. */
import { expect, test } from "bun:test";
import { Schema } from "effect";
import { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { describe, plan } from "../src/Promotion.ts";

test("promotion redacts paths and binds approval to the exact target, file, missing keys and force choice", () => {
  const preview = (
    api = "https://api.example",
    id = "one",
    path = "private",
    force = false,
    keys: string[] = [],
  ) =>
    plan(
      api,
      id,
      AppliedRouting.none,
      Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: { app: { url: "https://receiver.example/" + path } },
        connections: [{ source: "billing", destination: "app" }],
        sources: { billing: { verify: "stripe" } },
      }),
      force,
      new Set(keys),
    );
  const initial = preview();
  expect(JSON.stringify(initial) + describe(initial)).not.toContain("private");
  expect(initial.changes).toContain("+ connection billing → app");
  expect(initial.missingSecrets).toEqual(["billing"]);
  expect(describe(initial)).toContain("dh secrets set billing");
  for (const other of [
    preview("https://other.example"),
    preview(undefined, "two"),
    preview(undefined, undefined, "other"),
    preview(undefined, undefined, undefined, true),
    preview(undefined, undefined, undefined, false, ["billing"]),
  ])
    expect(other.confirm).not.toBe(initial.confirm);
});
