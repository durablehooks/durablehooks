/**
 * A filter's chip: what it shows of the current choice, quiet at its
 * default and filled with a × away from it, and that it tells its screen
 * only of a choice that differs from the current one, the × being a pick
 * of the default.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { Select, SelectEvents } from "@effect/ui-kit";
import { Effect } from "effect";
import { Filter, FilterEvents } from "#ui/filter";

const choices = [
  { value: "", label: "All" },
  { value: "github", label: "github" },
  { value: "stripe", label: "stripe", count: "40" },
];

const open = (value: string, defaultValue?: string) =>
  HtmlScene.make(Filter, {
    label: "Source",
    value,
    choices,
    ...(defaultValue === undefined ? {} : { defaultValue }),
  });

const remove = HtmlLocator.role("button", { name: "Remove the Source filter" });

describe("Filter", () => {
  it.effect("names what it narrows by, and shows the current choice", () =>
    Effect.gen(function* () {
      const narrowed = yield* open("github");
      narrowed
        .expect(HtmlLocator.role("combobox", { name: "Source" }))
        .toHaveText(/Source\s*github/);

      // The choice that narrows nothing is shown by its label too.
      const all = yield* open("");
      all
        .expect(HtmlLocator.role("combobox", { name: "Source" }))
        .toHaveText(/Source\s*All/);
    }),
  );

  it.effect("is quiet at its default, with no ×", () =>
    Effect.gen(function* () {
      const all = yield* open("");
      all.expect(remove).toBeAbsent();
      all
        .expect(Locator.attr("data-slot", "filter"))
        .toHaveAttribute("data-narrowed", false);

      // A default of its own: the canary's list is narrowed to "wrong" when
      // nobody chose, and its chip is quiet there.
      const byDefault = yield* open("github", "github");
      byDefault.expect(remove).toBeAbsent();
    }),
  );

  it.effect(
    "away from its default, is filled and has a × to return to it",
    () =>
      Effect.gen(function* () {
        const s = yield* open("github");
        s.expect(Locator.attr("data-slot", "filter")).toHaveAttribute(
          "data-narrowed",
          "",
        );
        s.click(remove).emitted(FilterEvents.Picked({ value: "" }));

        const elsewhere = yield* open("", "github");
        elsewhere
          .click(remove)
          .emitted(FilterEvents.Picked({ value: "github" }));
      }),
  );

  it.effect("shows the count of the current choice beside it", () =>
    Effect.gen(function* () {
      const s = yield* open("stripe");
      s.expect(HtmlLocator.role("combobox", { name: "Source" })).toHaveText(
        /Source\s*stripe\s*40/,
      );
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
