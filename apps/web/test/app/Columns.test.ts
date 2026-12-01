/**
 * Columns from the body: how the address's paths are read, why a typed
 * one is refused, and that the control tells its screen only the columns
 * chosen now.
 */
import { describe, expect, test } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Story } from "@effect/ui/testing";
import { Effect } from "effect";
import {
  ColumnsControl,
  ColumnsEvents,
  ColumnsMessage,
} from "../../src/app/components/Columns.ts";
import * as Columns from "../../src/app/domain/Columns.ts";

describe("Columns", () => {
  test("the address's paths are read leniently: each once, valid, at most three", () => {
    expect(Columns.chosen(undefined)).toEqual([]);
    expect(Columns.chosen("data.object.amount, type,type,$.x,a,b")).toEqual([
      "data.object.amount",
      "type",
      "a",
    ]);
    expect(Columns.inAddress([])).toBeUndefined();
    expect(Columns.inAddress(["a", "b.c"])).toBe("a,b.c");
  });

  test("a typed path is refused with why", () => {
    expect(Columns.refusal("data.object.amount", [])).toBeNull();
    expect(Columns.refusal("", [])).toContain("Type a path");
    expect(Columns.refusal("$.data", [])).toContain("dotted keys");
    expect(Columns.refusal("a", ["a"])).toBe("That column is shown already.");
    expect(Columns.refusal("d", ["a", "b", "c"])).toContain("At most 3");
  });

  it.effect("says how many columns are shown on its button", () =>
    Effect.gen(function* () {
      const none = yield* HtmlScene.make(ColumnsControl, { chosen: [] });
      none.expect(HtmlLocator.role("button", { name: "Columns" })).toExist();

      const two = yield* HtmlScene.make(ColumnsControl, {
        chosen: ["data.object.amount", "type"],
      });
      two.expect(HtmlLocator.role("button", { name: "Columns 2" })).toExist();
    }),
  );

  it.effect("adds a path typed in, and tells the screen every column", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(ColumnsControl, { chosen: ["type"] });
      story
        .send(ColumnsMessage.RequestedOpen())
        .send(ColumnsMessage.SubmittedPath({ path: " data.object.amount " }))
        .emitted(
          ColumnsEvents.Chose({ columns: ["type", "data.object.amount"] }),
        );
      expect(story.model).toEqual({ open: true, refused: null });
    }),
  );

  it.effect("refuses a path it cannot read, and tells the screen nothing", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(ColumnsControl, { chosen: [] });
      story.send(ColumnsMessage.SubmittedPath({ path: "data.*" }));
      expect(story.model.refused).toContain("dotted keys");
      expect(story.current.emitted).toEqual([]);

      // Closed, it forgets why.
      story.send(ColumnsMessage.RequestedClose());
      expect(story.model.refused).toBeNull();
    }),
  );

  it.effect("removes a column", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(ColumnsControl, {
        chosen: ["a", "b", "c"],
      });
      story
        .send(ColumnsMessage.PressedRemove({ path: "b" }))
        .emitted(ColumnsEvents.Chose({ columns: ["a", "c"] }));
    }),
  );
});
