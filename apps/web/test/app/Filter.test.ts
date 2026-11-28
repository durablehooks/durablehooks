/**
 * The filter above a list: what it shows of the current choice, and that
 * it tells its screen only of a choice that differs from the current one.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Select, SelectEvents } from "@effect/ui-kit";
import { Effect } from "effect";
import { Filter, FilterEvents } from "../../src/app/components/Filter.ts";

const choices = [
  { value: "", label: "All" },
  { value: "github", label: "github" },
  { value: "stripe", label: "stripe" },
];

const open = (value: string) =>
  HtmlScene.make(Filter, { label: "Source", value, choices });

describe("Filter", () => {
  it.effect("names what it narrows by, and shows the current choice", () =>
    Effect.gen(function* () {
      const narrowed = yield* open("stripe");
      narrowed
        .expect(HtmlLocator.role("combobox", { name: "Source" }))
        .toHaveText(/Source\s*stripe/);

      // The choice that narrows nothing is shown by its label too.
      const all = yield* open("");
      all
        .expect(HtmlLocator.role("combobox", { name: "Source" }))
        .toHaveText(/Source\s*All/);
    }),
  );

  it.effect("reports another choice, and not the one it already has", () =>
    Effect.gen(function* () {
      const s = yield* open("stripe");

      s.childEmit(
        Select,
        SelectEvents.Picked({ value: "github", reason: "item-press" }),
      ).emitted(FilterEvents.Picked({ value: "github" }));

      const same = yield* open("stripe");
      same.childEmit(
        Select,
        SelectEvents.Picked({ value: "stripe", reason: "item-press" }),
      );
      expect(same.current.emitted).toEqual([]);
    }),
  );
});
