/**
 * The filter bar: one group named Filters, in its order (the search, the
 * chips, what acts on the list), the search read when it is sent and
 * cleared by a link, and a chip that only a link sets, whose × is a link
 * back to the list without it. Drawn by a small component of its own, as a
 * view function is never on a screen alone; the chips with choices are
 * `Filter`s, tested in `Filter.test.ts`.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Scene } from "@effect/ui/testing";
import { Effect, Schema } from "effect";
import { cn } from "#lib/cn";
import { Filter } from "#ui/filter";
import {
  FilterActions,
  FilterBar,
  FilterSearch,
  RemovableFilter,
} from "#ui/filter-bar";

const DrawnMessage = UiSchema.TaggedEnum({
  Searched: { text: Schema.String },
});

const Drawn = Html.component({
  name: "Drawn",
  props: Schema.Struct({
    q: Schema.optional(Schema.String),
    target: Schema.optional(Schema.String),
  }),
  model: Schema.Struct({ searched: Schema.NullOr(Schema.String) }),
  message: DrawnMessage,
}).make({
  init: () => ({ searched: null }),
  update: { Searched: ($, { text }) => $.evolve({ searched: text }) },
  view: (h, model) => {
    const { q, target } = h.props;
    const bar = FilterBar(h).children(
      FilterSearch(h, {
        label: "Find people by address",
        placeholder: "Part of an email address",
        value: q,
        clear: q === undefined ? null : "/people",
        onSubmit: (text) => DrawnMessage.Searched({ text }),
      }),
      Filter(h, {
        key: "source",
        props: { label: "Source", value: "", choices: [] },
      }),
      target !== undefined &&
        RemovableFilter(h, {
          label: "Workspace",
          value: h.a.attr("href", "/workspaces/1").children(target),
          remove: "/log",
        }).attr("data-slot", "target"),
      FilterActions(h).children(
        h.button.class(cn("px-2")).attr("type", "button").children("Columns"),
      ),
    );
    return h.div.children(
      bar,
      h.output.attr("data-slot", "searched").children(model.searched ?? ""),
    );
  },
});

describe("FilterBar", () => {
  it.effect(
    "is one group: the search first, then the chips, then actions",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(Drawn, { target: "acme" });
        const bar = HtmlLocator.role("group", { name: "Filters" });
        s.expect(bar).toExist();
        s.expect(
          Locator.inside(
            bar,
            HtmlLocator.role("search", {
              name: "Find people by address",
            }),
          ),
        ).toExist();
        s.expect(
          Locator.inside(bar, Locator.attr("data-slot", "target")),
        ).toExist();
        s.expect(
          Locator.inside(bar, HtmlLocator.role("button", { name: "Columns" })),
        ).toExist();
        // The chips with choices are children of their own, in the bar.
        expect(
          Scene.children(s.view as never, Filter).map((child) => child.key),
        ).toEqual(["source"]);
        s.expect(bar).toHaveText(/^Search\s*Workspace acme\s*Columns$/);
      }),
  );

  it.effect(
    "sends what was typed, and starts from what the address holds",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(Drawn, {});
        s.expect(
          HtmlLocator.role("link", { name: "Clear the search" }),
        ).toBeAbsent();
        s.fire(Locator.attr("data-slot", "search-form"), "submit", {
          entries: [["q", "ana"]],
        })
          .expect(Locator.attr("data-slot", "searched"))
          .toHaveText("ana");
        // Enter sends it; a reader is told there is a button too.
        s.expect(
          HtmlLocator.role("button", { name: "Search" }),
        ).toHaveAttribute("type", "submit");

        const narrowed = yield* HtmlScene.make(Drawn, { q: "ana" });
        narrowed
          .expect(
            HtmlLocator.role("searchbox", { name: "Find people by address" }),
          )
          .toHaveAttribute("value", "ana");
        narrowed
          .expect(HtmlLocator.role("link", { name: "Clear the search" }))
          .toHaveAttribute("href", "/people");
      }),
  );

  it.effect("removes a chip that only a link sets with a link", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Drawn, { target: "acme" });
      s.expect(Locator.attr("data-slot", "target")).toHaveText(
        "Workspace acme",
      );
      s.expect(
        HtmlLocator.role("link", { name: "Remove the Workspace filter" }),
      ).toHaveAttribute("href", "/log");
      s.expect(HtmlLocator.role("link", { name: "acme" })).toHaveAttribute(
        "href",
        "/workspaces/1",
      );
    }),
  );
});
