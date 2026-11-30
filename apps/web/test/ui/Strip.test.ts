/**
 * The strip: one cell per step, oldest first, each read out by its label
 * and marked by its tone. Drawn by a small component of its own, as a view
 * function is never on a screen alone.
 */
import { describe } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Html } from "@effect/ui/html";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { Effect, Schema } from "effect";
import { Strip, StripCell } from "#ui/strip";

const Tone = Schema.Literals(["quiet", "marked", "empty"]);

const Drawn = Html.component({
  name: "Drawn",
  props: Schema.Struct({
    cells: Schema.Array(Schema.Struct({ tone: Tone, label: Schema.String })),
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: {},
  view: (h) =>
    Strip(h, { label: "steady, the last three hours" }).children(
      h.props.cells.map((cell) => StripCell(h, cell).key(cell.label)),
    ),
});

describe("Strip", () => {
  it.effect(
    "is a list named for what it shows, a cell per step, in order",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(Drawn, {
          cells: [
            { tone: "empty", label: "09:00: nothing sent" },
            { tone: "marked", label: "10:00: 1 wrong" },
            { tone: "quiet", label: "11:00: all right" },
          ],
        });

        const strip = HtmlLocator.role("list", {
          name: "steady, the last three hours",
        });
        s.expect(strip).toExist();
        s.expect(
          Locator.inside(strip, HtmlLocator.role("listitem")),
        ).toHaveCount(3);
        s.expect(
          HtmlLocator.role("listitem", { name: "10:00: 1 wrong" }),
        ).toHaveAttribute("data-tone", "marked");
        // The label is the tooltip too.
        s.expect(
          HtmlLocator.role("listitem", { name: "09:00: nothing sent" }),
        ).toHaveAttribute("title", "09:00: nothing sent");
        s.expect(strip).toHaveText("");
      }),
  );
});
